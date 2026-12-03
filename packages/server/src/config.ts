import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createCodexSummarizer, createHttpSummarizer, isLoopbackHost } from '@hivemagnus/emberfold/adapters';
import type { Adapters, Summarizer } from '@hivemagnus/emberfold';

const HttpProvider = z.object({ type: z.literal('http'), id: z.string().min(1), base_url: z.string().url(), model: z.string().min(1),
  api_key_env: z.string().optional(), input_tokens_path: z.string().optional(), timeout_ms: z.number().int().positive().optional() }).strict();
const CodexProvider = z.object({ type: z.literal('codex'), id: z.string().min(1), command: z.string().min(1), model: z.string().min(1),
  cwd: z.string().min(1), effort: z.string().optional(), auth_mode: z.enum(['chatgpt', 'apiKey']).optional(), timeout_ms: z.number().int().positive().optional() }).strict();
const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Invalid environment variable name');
const EmberpathProvider = z.object({ type: z.literal('emberpath'), id: z.string().min(1), model: z.string().min(1),
  base_url: z.string().url().optional(), base_url_env: EnvName.default('EMBERPATH_URL'), api_key_env: EnvName.default('EMBERPATH_API_KEY'),
  input_tokens_path: z.string().optional(), timeout_ms: z.number().int().positive().optional() }).strict();
/** Oathweave client-credentials tokens accepted as well as the static bearer: exact audience, and the scope in `scope` or `permissions`. */
const OathweaveConfig = z.object({ issuer: z.union([z.string().url(), z.array(z.string().url()).min(1)]),
  native_issuers: z.array(z.string()).optional(), audience: z.string().min(1).default('emberfold'), jwks_url: z.string().url(),
  scope: z.string().regex(/^[\x21-\x7e]{1,128}$/, 'Invalid scope').default('emberfold:context') }).strict();
export const ServiceConfigSchema = z.object({ providers: z.array(z.discriminatedUnion('type', [HttpProvider, EmberpathProvider, CodexProvider])).default([]),
  default_provider_id: z.string().optional(), token_env: z.string().default('EMBERFOLD_API_TOKEN'),
  host: z.enum(['127.0.0.1', '::1', '0.0.0.0']).default('127.0.0.1'), port: z.number().int().min(0).max(65535).default(8096),
  max_body_bytes: z.number().int().positive().default(16777216), concurrency: z.number().int().min(1).max(128).default(2),
  timeout_ms: z.number().int().positive().default(120000), oathweave: OathweaveConfig.optional() }).strict();
export type ServiceConfig = z.infer<typeof ServiceConfigSchema>;
type EmberpathProviderConfig = z.infer<typeof EmberpathProvider>;
/** Resolves an `emberpath` provider into the shared OpenAI-compatible `http` configuration at `<emberpath>/v1`. */
export function emberpathHttpConfig(provider: EmberpathProviderConfig, env: NodeJS.ProcessEnv = process.env) {
  const configured = provider.base_url ?? env[provider.base_url_env];
  if (!configured) throw new Error('PROVIDER_UNCONFIGURED: Emberpath URL is missing');
  let url: URL;
  try { url = new URL(configured); } catch { throw new Error('Invalid provider URL'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) throw new Error('Invalid provider URL: Emberpath requires HTTPS');
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith('/v1') ? path : `${path}/v1`;
  return { id: provider.id, base_url: url.href, model: provider.model, api_key_env: provider.api_key_env,
    input_tokens_path: provider.input_tokens_path, timeout_ms: provider.timeout_ms };
}
export function configureProviders(config: ServiceConfig, env: NodeJS.ProcessEnv = process.env): Map<string, Summarizer> {
  const providers = new Map<string, Summarizer>();
  for (const provider of config.providers) {
    if (providers.has(provider.id)) throw new Error('Duplicate provider ID');
    providers.set(provider.id, provider.type === 'http' ? createHttpSummarizer(provider, env)
      : provider.type === 'emberpath' ? createHttpSummarizer(emberpathHttpConfig(provider, env), env) : createCodexSummarizer(provider, env));
  }
  if (config.default_provider_id && !providers.has(config.default_provider_id)) throw new Error('Default provider is absent');
  return providers;
}
/** The environment variable that allows `emberfold serve` to bind a non-loopback address (the container image sets it). */
export const ALLOW_NON_LOOPBACK_ENV = 'EMBERFOLD_ALLOW_NON_LOOPBACK';
/**
 * Why `emberfold serve` must not bind `host`, or undefined when it may. A loopback address is
 * always allowed. Any other address makes the service reachable from the network, so it needs
 * the operator's explicit word: `--allow-non-loopback` or `EMBERFOLD_ALLOW_NON_LOOPBACK=true`.
 */
export function bindProblem(host: string, allowed: boolean): string | undefined {
  if (host === '::1' || isLoopbackHost(host) || allowed) return undefined;
  return `BIND_REFUSED: host ${host} is not a loopback address; pass --allow-non-loopback or set ${ALLOW_NON_LOOPBACK_ENV}=true to listen on it`;
}
export async function loadServiceConfig(path?: string): Promise<ServiceConfig> {
  return ServiceConfigSchema.parse(path ? JSON.parse(await readFile(path, 'utf8')) : {});
}
export function requestAdapters(value: { provider_id?: string | undefined; tokenizer_id?: string | undefined }, config: ServiceConfig,
  providers: Map<string, Summarizer>, signal: AbortSignal): Adapters {
  const id = value.provider_id ?? config.default_provider_id;
  const summarizer = id ? providers.get(id) : undefined;
  if (id && !summarizer) throw new Error('PROVIDER_UNCONFIGURED: unknown provider ID');
  const tokenizer = value.tokenizer_id ? providers.get(value.tokenizer_id) : undefined;
  if (value.tokenizer_id && !tokenizer?.countTokens) throw new Error('TOKENIZER_UNAVAILABLE: unknown tokenizer ID');
  return { signal, ...(summarizer ? { summarizer } : {}), ...(tokenizer?.countTokens ? { countTokens: tokenizer.countTokens } : {}) };
}
