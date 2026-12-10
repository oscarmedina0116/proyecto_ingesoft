import { describe, expect, it } from 'vitest';
import { TokenCipherError, TokenCipherService } from './token-cipher';

describe('[T04 / SCRUM-8] TokenCipherService — Cifrador y Descifrador AES-256-GCM de Tokens OAuth', () => {
  const SAMPLE_KEY_V1 = TokenCipherService.generateRandomKeyHex();
  const SAMPLE_KEY_V2 = TokenCipherService.generateRandomKeyHex();
  const SAMPLE_REFRESH_TOKEN =
    '1//0gSampleGoogleRefreshToken_UNALSpace-SedeBogota-2026_XyZ987';
  const SAMPLE_USER_ID = 'c0000000-0000-4ccc-cccc-000000000001';

  it('cifra y descifra simétricamente un refresh_token en formato Buffer (BYTEA) y Base64', () => {
    let cipherService = new TokenCipherService(SAMPLE_KEY_V1, 1);
    let encryptedResult = cipherService.encryptToken(
      SAMPLE_REFRESH_TOKEN,
      SAMPLE_USER_ID
    );

    expect(Buffer.isBuffer(encryptedResult.encryptedBuffer)).toBe(true);
    expect(encryptedResult.keyVersion).toBe(1);
    expect(
      encryptedResult.encryptedBuffer.toString('utf-8')
    ).not.toContain(SAMPLE_REFRESH_TOKEN);

    let decryptedFromBuffer = cipherService.decryptToken(
      encryptedResult.encryptedBuffer,
      SAMPLE_USER_ID,
      1
    );
    let decryptedFromBase64 = cipherService.decryptToken(
      encryptedResult.encryptedBase64,
      SAMPLE_USER_ID,
      1
    );

    expect(decryptedFromBuffer).toBe(SAMPLE_REFRESH_TOKEN);
    expect(decryptedFromBase64).toBe(SAMPLE_REFRESH_TOKEN);
  });

  it('utiliza un IV aleatorio criptográfico distinto en cada cifrado (seguridad semántica)', () => {
    let cipherService = new TokenCipherService(SAMPLE_KEY_V1, 1);

    let firstEncryption = cipherService.encryptToken(SAMPLE_REFRESH_TOKEN);
    let secondEncryption = cipherService.encryptToken(SAMPLE_REFRESH_TOKEN);

    expect(
      firstEncryption.encryptedBuffer.equals(secondEncryption.encryptedBuffer)
    ).toBe(false);
    expect(cipherService.decryptToken(firstEncryption.encryptedBuffer)).toBe(
      SAMPLE_REFRESH_TOKEN
    );
    expect(cipherService.decryptToken(secondEncryption.encryptedBuffer)).toBe(
      SAMPLE_REFRESH_TOKEN
    );
  });

  it('detecta adulteración de integridad (tampering) en el ciphertext, AuthTag, cabecera o contexto AAD', () => {
    let cipherService = new TokenCipherService(SAMPLE_KEY_V1, 1);
    let encryptedResult = cipherService.encryptToken(
      SAMPLE_REFRESH_TOKEN,
      SAMPLE_USER_ID
    );

    let tamperedBuffer = Buffer.from(encryptedResult.encryptedBuffer);
    tamperedBuffer[tamperedBuffer.length - 1] ^= 0xff;

    expect(() =>
      cipherService.decryptToken(tamperedBuffer, SAMPLE_USER_ID)
    ).toThrow(TokenCipherError);

    let wrongUserContextId = 'c0000000-0000-4ccc-cccc-000000000099';
    expect(() =>
      cipherService.decryptToken(
        encryptedResult.encryptedBuffer,
        wrongUserContextId
      )
    ).toThrow(/Falló la verificación de autenticidad/);
  });

  it('soporta rotación de claves (clave_version 1 -> 2) sin perder tokens cifrados previamente', () => {
    let cipherV1 = new TokenCipherService(SAMPLE_KEY_V1, 1);
    let legacyEncryptedPayload = cipherV1.encryptToken(
      SAMPLE_REFRESH_TOKEN,
      SAMPLE_USER_ID
    );

    let rotatedCipherV2 = TokenCipherService.fromEnvironment({
      NODE_ENV: 'test',
      TOKEN_ENCRYPTION_KEY: SAMPLE_KEY_V2,
      TOKEN_ENCRYPTION_KEY_VERSION: '2',
      TOKEN_ENCRYPTION_PREVIOUS_KEYS: `1:${SAMPLE_KEY_V1}`,
    });

    expect(
      rotatedCipherV2.decryptToken(
        legacyEncryptedPayload.encryptedBuffer,
        SAMPLE_USER_ID
      )
    ).toBe(SAMPLE_REFRESH_TOKEN);

    let reEncryptedV2 = rotatedCipherV2.rotateEncryptedToken(
      legacyEncryptedPayload.encryptedBuffer,
      SAMPLE_USER_ID
    );
    expect(reEncryptedV2.keyVersion).toBe(2);
    expect(
      rotatedCipherV2.decryptToken(
        reEncryptedV2.encryptedBuffer,
        SAMPLE_USER_ID,
        2
      )
    ).toBe(SAMPLE_REFRESH_TOKEN);
  });

  it('rechaza claves inválidas, tokens vacíos y nunca expone el token en mensajes de error', () => {
    expect(() => new TokenCipherService('clave-corta', 1)).toThrow(
      TokenCipherError
    );

    let cipherService = new TokenCipherService(SAMPLE_KEY_V1, 1);
    expect(() => cipherService.encryptToken('   ')).toThrow(
      /No se puede cifrar un token vacío/
    );

    let wrongKeyCipher = new TokenCipherService(SAMPLE_KEY_V2, 1);
    let encryptedWithV1 = cipherService.encryptToken(SAMPLE_REFRESH_TOKEN);

    try {
      wrongKeyCipher.decryptToken(encryptedWithV1.encryptedBuffer);
      expect.unreachable('Debió fallar con clave incorrecta');
    } catch (caughtError) {
      expect(caughtError).toBeInstanceOf(TokenCipherError);
      expect((caughtError as Error).message).not.toContain(
        SAMPLE_REFRESH_TOKEN
      );
      expect((caughtError as Error).message).not.toContain(SAMPLE_KEY_V1);
      expect((caughtError as Error).message).not.toContain(SAMPLE_KEY_V2);
    }
  });
});
