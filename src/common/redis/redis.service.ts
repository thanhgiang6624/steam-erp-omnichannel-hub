import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Redis wrapper providing distributed idempotency locks, caching, and health checks.
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;

  constructor(private readonly configService: ConfigService) {
    const host = this.configService.get<string>('REDIS_HOST', 'localhost');
    const port = Number(this.configService.get<string | number>('REDIS_PORT', 6379));
    const password = this.configService.get<string>('REDIS_PASSWORD');

    this.client = new Redis({
      host,
      port,
      password: password && password.trim().length > 0 ? password : undefined,
      lazyConnect: false,
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => Math.min(times * 200, 3000),
    });

    this.client.on('connect', () => {
      this.logger.log(`Connected to Redis at ${host}:${port}`);
    });

    this.client.on('error', (err) => {
      this.logger.error(`Redis error: ${err.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }

  /**
   * Acquires an atomic NX lock with TTL to prevent concurrent duplicate processing.
   */
  async acquireIdempotencyLock(key: string, ttlSeconds = 60): Promise<boolean> {
    const result = await this.client.set(key, 'LOCKED', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  async getRawValue(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async getCachedResult<T = unknown>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    if (!raw || raw === 'LOCKED') {
      return null;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setCachedResult(key: string, value: unknown, ttlSeconds = 86400): Promise<void> {
    await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async releaseLock(key: string): Promise<void> {
    await this.client.del(key);
  }

  async ping(): Promise<string> {
    return this.client.ping();
  }
}
