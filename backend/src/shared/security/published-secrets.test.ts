import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PUBLISHED_JWT_SECRETS,
  resolveJwtSecret,
} from '../middlewares/auth-jwt';
import {
  PUBLISHED_ENCRYPTION_KEYS_HEX,
  TokenCipherService,
} from './token-cipher';

const STRONG_SECRET = 'x'.repeat(48);

describe('Secretos publicados en el repositorio', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolveJwtSecret', () => {
    it('usa JWT_SECRET cuando es largo y no está publicado', () => {
      expect(resolveJwtSecret({ JWT_SECRET: STRONG_SECRET })).toBe(STRONG_SECRET);
    });

    it.each([
      ['ausente', undefined],
      ['corto', 'corto'],
      ['publicado', PUBLISHED_JWT_SECRETS[0]],
    ])('falla en producción con JWT_SECRET %s', (_caso, secret) => {
      expect(() =>
        resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: secret })
      ).toThrow(/JWT_SECRET/);
    });

    it('fuera de producción usa un secreto aleatorio, nunca el publicado', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let first = resolveJwtSecret({ JWT_SECRET: PUBLISHED_JWT_SECRETS[0] });
      let second = resolveJwtSecret({});
      expect(first).not.toBe(PUBLISHED_JWT_SECRETS[0]);
      expect(first.length).toBeGreaterThanOrEqual(32);
      expect(second).toBe(first);
    });
  });

  describe('TokenCipherService.fromEnvironment', () => {
    it('falla en producción con la clave publicada', () => {
      expect(() =>
        TokenCipherService.fromEnvironment({
          NODE_ENV: 'production',
          TOKEN_ENCRYPTION_KEY: PUBLISHED_ENCRYPTION_KEYS_HEX[0],
        })
      ).toThrow(/publicada/);
    });

    it('fuera de producción reemplaza la clave publicada por una aleatoria', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let withPublishedKey = TokenCipherService.fromEnvironment({
        TOKEN_ENCRYPTION_KEY: PUBLISHED_ENCRYPTION_KEYS_HEX[0],
      });
      let knownKeyCipher = new TokenCipherService(
        PUBLISHED_ENCRYPTION_KEYS_HEX[0],
        1
      );
      let encrypted = withPublishedKey.encryptToken('1//refresh-de-prueba').encryptedBuffer;

      expect(() => knownKeyCipher.decryptToken(encrypted)).toThrow();
      expect(withPublishedKey.decryptToken(encrypted)).toBe(
        '1//refresh-de-prueba'
      );
    });
  });
});
