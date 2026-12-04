import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('development dependency security', () => {
  it.each(['eslint', '@eslint/config-array', '@typescript-eslint/typescript-estree'])(
    'rejects oversized glob preprocessing through %s', dependency => {
      const dependencyRequire = createRequire(require.resolve(dependency));
      const { Minimatch } = dependencyRequire('minimatch') as typeof import('minimatch');
      const pattern = Array(8).fill('**/../segment/leaf').join('/');
      expect(() => new Minimatch(pattern, { optimizationLevel: 2, braceExpandMax: 16 })).toThrow(RangeError);
      expect(new Minimatch('**/segment/leaf', { optimizationLevel: 2 }).match('example/segment/leaf')).toBe(true);
    }
  );
});
