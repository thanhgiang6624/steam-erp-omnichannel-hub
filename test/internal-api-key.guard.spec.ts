import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InternalApiKeyGuard } from '../src/common/guards/internal-api-key.guard';

function mockExecutionContext(headers: Record<string, string | undefined>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe('InternalApiKeyGuard (TC-051)', () => {
  const configMock = {
    get: (key: string) => (key === 'INTERNAL_SERVICE_SECRET' ? 'secret_2026' : undefined),
  } as unknown as ConfigService;

  const guard = new InternalApiKeyGuard(configMock);

  it('rejects missing X-Internal-Api-Key with UnauthorizedException', () => {
    assert.throws(
      () => guard.canActivate(mockExecutionContext({})),
      UnauthorizedException,
    );
  });

  it('rejects invalid X-Internal-Api-Key with UnauthorizedException', () => {
    assert.throws(
      () => guard.canActivate(mockExecutionContext({ 'x-internal-api-key': 'wrong_key' })),
      UnauthorizedException,
    );
  });

  it('allows valid X-Internal-Api-Key', () => {
    const allowed = guard.canActivate(
      mockExecutionContext({ 'x-internal-api-key': 'secret_2026' }),
    );
    assert.equal(allowed, true);
  });
});
