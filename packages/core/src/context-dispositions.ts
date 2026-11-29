import type { ChatMessage } from './contracts.js';
import { sha256 } from './integrity.js';

/** Describe the legacy fitter's ordered subsequence, rewritten system checkpoint and bounded tool excerpts. */
export function describeModelContext(original: readonly ChatMessage[], fitted: readonly ChatMessage[]) {
  const digest = (message: ChatMessage) => sha256(JSON.stringify(message));
  const remaining = original.map((message, index) => ({ index, message, sha256: digest(message) }));
  let cursor = 0;
  const selected = fitted.map((message, outputIndex) => {
    const outputSha256 = digest(message);
    let source = -1;
    for (let i = cursor; i < remaining.length; i++) {
      const item = remaining[i]!;
      if (item.sha256 === outputSha256 || (i === 0 && outputIndex === 0 && message.role === 'system' && item.message.role === 'system')
        || (item.message.role === 'tool' && message.role === 'tool' && message.tool_call_id && message.tool_call_id === item.message.tool_call_id)) { source = i; break; }
    }
    if (source < 0) throw Error('Fitted message has no matching source');
    cursor = source + 1;
    return { source, outputIndex, outputSha256, disposition: remaining[source]!.sha256 === outputSha256 ? 'retained' : message.role === 'system' ? 'checkpointed' : 'shortened' };
  });
  const bySource = new Map(selected.map(item => [item.source,item]));
  return { version:'emberfold-context/1', unit:'message', sources:remaining.map(item => ({
    index:item.index, role:item.message.role, sha256:item.sha256, ...(item.message.tool_call_id ? {toolCallId:item.message.tool_call_id}:{}),
    ...(bySource.get(item.index) ?? {disposition:'omitted',outputIndex:null,outputSha256:null})
  })), limitations:['Request construction and context fitting only. Model-internal attention is unavailable.'] };
}
