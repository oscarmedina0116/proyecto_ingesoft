import crypto from 'node:crypto';

export const AES_GCM_ALGORITHM = 'aes-256-gcm';
export const SYMMETRIC_KEY_BYTE_LENGTH = 32;
export const GCM_IV_BYTE_LENGTH = 12;
export const GCM_AUTH_TAG_BYTE_LENGTH = 16;
export const ENVELOPE_FORMAT_VERSION = 1;
export const ENVELOPE_HEADER_BYTE_LENGTH = 3;
export const MINIMUM_ENVELOPE_BYTE_LENGTH =
  ENVELOPE_HEADER_BYTE_LENGTH +
  GCM_IV_BYTE_LENGTH +
  GCM_AUTH_TAG_BYTE_LENGTH +
  1;
export const MAX_POSTGRES_SMALLINT_KEY_VERSION = 32767;
export const DEFAULT_KEY_VERSION = 1;
/**
 * Claves que estuvieron publicadas en el repositorio (código o `.env.example`).
 * Un refresh token cifrado con una clave pública está, en la práctica, en texto plano.
 */
export const PUBLISHED_ENCRYPTION_KEYS_HEX: readonly string[] = [
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
];

/**
 * Clave aleatoria de respaldo fuera de producción, distinta en cada arranque del proceso.
 * Los tokens cifrados con ella no se pueden leer tras reiniciar: hay que reconectar Google.
 */
let ephemeralDevelopmentKeyHex: string | null = null;

export type TokenCipherErrorCode =
  | 'INVALID_ENCRYPTION_KEY'
  | 'INVALID_KEY_VERSION'
  | 'EMPTY_TOKEN_PAYLOAD'
  | 'MALFORMED_ENCRYPTED_ENVELOPE'
  | 'UNSUPPORTED_ENVELOPE_VERSION'
  | 'UNKNOWN_KEY_VERSION'
  | 'KEY_VERSION_MISMATCH'
  | 'TOKEN_DECRYPTION_FAILED';

/**
 * Error especializado para operaciones criptográficas sobre tokens OAuth 2.0.
 * Garantiza que ningún mensaje de error filtre fragmentos de claves ni de tokens en logs (REQ-03 §7.4).
 */
export class TokenCipherError extends Error {
  public readonly errorCode: TokenCipherErrorCode;

  /**
   * Construye una instancia de TokenCipherError con código tipado.
   *
   * @param {string} safeMessage Mensaje seguro sin material criptográfico sensible.
   * @param {TokenCipherErrorCode} errorCode Código identificador de la causa del fallo.
   */
  constructor(safeMessage: string, errorCode: TokenCipherErrorCode) {
    super(safeMessage);
    this.name = 'TokenCipherError';
    this.errorCode = errorCode;
  }
}

export interface EncryptedTokenPayload {
  readonly encryptedBuffer: Buffer;
  readonly encryptedBase64: string;
  readonly keyVersion: number;
}

/**
 * Servicio criptográfico de cifrado y descifrado autenticado (AES-256-GCM) para tokens OAuth 2.0 en reposo.
 * Implementa la subtarea [T04] (SCRUM-8) compatible con `conexiones_google.refresh_token_cifrado` (`BYTEA`)
 * y rotación de claves mediante `conexiones_google.clave_version` (`SMALLINT`).
 *
 * Estructura binaria del sobre (`BYTEA`):
 * - Byte 0 (1B): Versión del formato del sobre (`0x01`).
 * - Bytes 1..2 (2B, UInt16BE): Versión de la clave (`clave_version`, 1..32767).
 * - Bytes 3..14 (12B): Vector de inicialización aleatorio criptográfico (IV de 96 bits).
 * - Bytes 15..30 (16B): Etiqueta de autenticación GCM (Auth Tag de 128 bits).
 * - Bytes 31..N: Texto cifrado del token (`ciphertext`).
 */
export class TokenCipherService {
  private readonly activeKeyVersion: number;
  private readonly keyringByVersion: Map<number, Buffer>;

  /**
   * Inicializa el cifrador con una clave activa y un mapa opcional de claves anteriores para rotación.
   *
   * @param {string | Buffer} activeKeyMaterial Clave maestra activa de 256 bits (64 hex, Base64 o Buffer de 32 bytes).
   * @param {number} [activeKeyVersion] Número de versión activa (1..32767, compatible con PostgreSQL SMALLINT).
   * @param {Record<number, string | Buffer>} [previousKeysByVersion] Claves históricas indexadas por versión.
   */
  constructor(
    activeKeyMaterial: string | Buffer,
    activeKeyVersion: number = DEFAULT_KEY_VERSION,
    previousKeysByVersion: Record<number, string | Buffer> = {}
  ) {
    TokenCipherService.validateKeyVersionNumber(activeKeyVersion);
    this.activeKeyVersion = activeKeyVersion;
    this.keyringByVersion = new Map<number, Buffer>();

    for (let [versionText, rawHistoricalKey] of Object.entries(
      previousKeysByVersion
    )) {
      let parsedVersionNumber = Number(versionText);
      TokenCipherService.validateKeyVersionNumber(parsedVersionNumber);
      let historicalKeyBuffer =
        TokenCipherService.parseSymmetricKey(rawHistoricalKey);
      this.keyringByVersion.set(parsedVersionNumber, historicalKeyBuffer);
    }

    let parsedActiveKeyBuffer =
      TokenCipherService.parseSymmetricKey(activeKeyMaterial);
    this.keyringByVersion.set(activeKeyVersion, parsedActiveKeyBuffer);
  }

  /**
   * Genera una nueva clave aleatoria criptográficamente segura de 256 bits en formato hexadecimal (64 caracteres).
   *
   * @returns {string} Clave simétrica aleatoria codificada en hexadecimal.
   */
  public static generateRandomKeyHex(): string {
    return crypto.randomBytes(SYMMETRIC_KEY_BYTE_LENGTH).toString('hex');
  }

  /**
   * Valida que el número de versión de clave sea un entero positivo compatible con `SMALLINT` en PostgreSQL.
   *
   * @param {number} keyVersion Versión de clave a validar.
   * @returns {void}
   */
  public static validateKeyVersionNumber(keyVersion: number): void {
    if (
      !Number.isInteger(keyVersion) ||
      keyVersion < 1 ||
      keyVersion > MAX_POSTGRES_SMALLINT_KEY_VERSION
    ) {
      throw new TokenCipherError(
        'La versión de la clave de cifrado (clave_version) debe ser un entero entre 1 y 32767.',
        'INVALID_KEY_VERSION'
      );
    }
  }

  /**
   * Decodifica y valida una clave simétrica de exactamente 32 bytes (256 bits) desde Hex, Base64 o Buffer.
   *
   * @param {string | Buffer} rawKeyMaterial Material de clave sin procesar.
   * @returns {Buffer} Buffer inmutable de 32 bytes listo para AES-256-GCM.
   */
  public static parseSymmetricKey(rawKeyMaterial: string | Buffer): Buffer {
    if (Buffer.isBuffer(rawKeyMaterial)) {
      if (rawKeyMaterial.length !== SYMMETRIC_KEY_BYTE_LENGTH) {
        throw new TokenCipherError(
          'La clave de cifrado de tokens debe tener exactamente 32 bytes (256 bits).',
          'INVALID_ENCRYPTION_KEY'
        );
      }
      return Buffer.from(rawKeyMaterial);
    }

    let trimmedKeyString = String(rawKeyMaterial || '').trim();
    if (!trimmedKeyString) {
      throw new TokenCipherError(
        'La clave de cifrado TOKEN_ENCRYPTION_KEY no puede estar vacía.',
        'INVALID_ENCRYPTION_KEY'
      );
    }

    if (/^[0-9a-fA-F]{64}$/.test(trimmedKeyString)) {
      return Buffer.from(trimmedKeyString, 'hex');
    }

    let base64DecodedBuffer = Buffer.from(trimmedKeyString, 'base64');
    if (base64DecodedBuffer.length === SYMMETRIC_KEY_BYTE_LENGTH) {
      return base64DecodedBuffer;
    }

    throw new TokenCipherError(
      'Formato inválido en TOKEN_ENCRYPTION_KEY: se requieren 64 caracteres hexadecimales o 32 bytes codificados en Base64.',
      'INVALID_ENCRYPTION_KEY'
    );
  }

  /**
   * Construye una instancia de `TokenCipherService` leyendo las variables `TOKEN_ENCRYPTION_KEY`,
   * `TOKEN_ENCRYPTION_KEY_VERSION` y `TOKEN_ENCRYPTION_PREVIOUS_KEYS` del entorno.
   *
   * @param {NodeJS.ProcessEnv} [environmentVariables] Variables de entorno (por defecto `process.env`).
   * @returns {TokenCipherService} Instancia configurada con el llavero activo e histórico.
   */
  public static fromEnvironment(
    environmentVariables: NodeJS.ProcessEnv = process.env
  ): TokenCipherService {
    let rawActiveKey = (environmentVariables.TOKEN_ENCRYPTION_KEY || '').trim();
    let isProductionEnvironment =
      environmentVariables.NODE_ENV === 'production';

    if (PUBLISHED_ENCRYPTION_KEYS_HEX.includes(rawActiveKey.toLowerCase())) {
      if (isProductionEnvironment) {
        throw new TokenCipherError(
          'TOKEN_ENCRYPTION_KEY usa una clave publicada en el repositorio; genera una nueva.',
          'INVALID_ENCRYPTION_KEY'
        );
      }
      rawActiveKey = '';
    }

    if (!rawActiveKey) {
      if (isProductionEnvironment) {
        throw new TokenCipherError(
          'TOKEN_ENCRYPTION_KEY es obligatoria en entorno de producción.',
          'INVALID_ENCRYPTION_KEY'
        );
      }
      if (!ephemeralDevelopmentKeyHex) {
        ephemeralDevelopmentKeyHex = crypto.randomBytes(32).toString('hex');
        console.warn(
          '[UNAL-SPACE] TOKEN_ENCRYPTION_KEY ausente o publicada: se usa una clave aleatoria temporal. Al reiniciar el backend habrá que reconectar Google Calendar. Define TOKEN_ENCRYPTION_KEY en backend/.env.'
        );
      }
      rawActiveKey = ephemeralDevelopmentKeyHex;
    }

    let configuredVersionText = (
      environmentVariables.TOKEN_ENCRYPTION_KEY_VERSION || ''
    ).trim();
    let activeVersionNumber = configuredVersionText
      ? Number(configuredVersionText)
      : DEFAULT_KEY_VERSION;

    let previousKeysRecord: Record<number, string> = {};
    let rawPreviousKeysList = (
      environmentVariables.TOKEN_ENCRYPTION_PREVIOUS_KEYS || ''
    ).trim();

    if (rawPreviousKeysList) {
      let keyEntries = rawPreviousKeysList
        .split(',')
        .map((entryItem) => entryItem.trim())
        .filter((entryItem) => entryItem.length > 0);

      for (let keyEntry of keyEntries) {
        let separatorIndex = keyEntry.indexOf(':');
        if (separatorIndex <= 0) {
          throw new TokenCipherError(
            'Formato inválido en TOKEN_ENCRYPTION_PREVIOUS_KEYS. Use "version:claveHex,version2:claveHex2".',
            'INVALID_ENCRYPTION_KEY'
          );
        }
        let parsedVersion = Number(keyEntry.slice(0, separatorIndex).trim());
        let parsedKeyText = keyEntry.slice(separatorIndex + 1).trim();
        TokenCipherService.validateKeyVersionNumber(parsedVersion);
        previousKeysRecord[parsedVersion] = parsedKeyText;
      }
    }

    return new TokenCipherService(
      rawActiveKey,
      activeVersionNumber,
      previousKeysRecord
    );
  }

  /**
   * Obtiene el número de versión de la clave activa utilizada para nuevos cifrados.
   *
   * @returns {number} Versión actual de la clave (`clave_version`).
   */
  public getActiveKeyVersion(): number {
    return this.activeKeyVersion;
  }

  /**
   * Construye los datos adicionales autenticados (AAD) que vinculan criptográficamente
   * la cabecera del sobre y el contexto opcional (ej. `usuarioId`) para impedir ataques de sustitución.
   *
   * @param {Buffer} headerBuffer Cabecera de 3 bytes (`[formatVersion, keyVersion]`).
   * @param {string} [associatedContext] Identificador contextual opcional (ej. UUID del estudiante).
   * @returns {Buffer} Buffer AAD autenticado por AES-256-GCM.
   */
  private buildAdditionalAuthenticatedData(
    headerBuffer: Buffer,
    associatedContext?: string
  ): Buffer {
    if (!associatedContext) {
      return headerBuffer;
    }
    let contextBuffer = Buffer.from(associatedContext, 'utf-8');
    return Buffer.concat([headerBuffer, Buffer.from(':'), contextBuffer]);
  }

  /**
   * Cifra un token OAuth en texto plano utilizando AES-256-GCM con IV aleatorio de 96 bits
   * y empaqueta el resultado como `Buffer` (`BYTEA` en PostgreSQL) y cadena Base64.
   *
   * @param {string} plainTokenText Token en texto plano (ej. `refresh_token` emitido por Google).
   * @param {string} [associatedContext] Contexto autenticado opcional (ej. `usuarioId` dueño del token).
   * @returns {EncryptedTokenPayload} Sobre binario cifrado (`BYTEA`), representación Base64 y `keyVersion`.
   */
  public encryptToken(
    plainTokenText: string,
    associatedContext?: string
  ): EncryptedTokenPayload {
    if (typeof plainTokenText !== 'string' || plainTokenText.trim().length === 0) {
      throw new TokenCipherError(
        'No se puede cifrar un token vacío o nulo.',
        'EMPTY_TOKEN_PAYLOAD'
      );
    }

    let activeKeyBuffer = this.keyringByVersion.get(this.activeKeyVersion);
    if (!activeKeyBuffer) {
      throw new TokenCipherError(
        'La clave activa de cifrado no se encuentra disponible en el llavero.',
        'UNKNOWN_KEY_VERSION'
      );
    }

    let headerBuffer = Buffer.alloc(ENVELOPE_HEADER_BYTE_LENGTH);
    headerBuffer.writeUInt8(ENVELOPE_FORMAT_VERSION, 0);
    headerBuffer.writeUInt16BE(this.activeKeyVersion, 1);

    let initializationVector = crypto.randomBytes(GCM_IV_BYTE_LENGTH);
    let aadBuffer = this.buildAdditionalAuthenticatedData(
      headerBuffer,
      associatedContext
    );

    let cipherInstance = crypto.createCipheriv(
      AES_GCM_ALGORITHM,
      activeKeyBuffer,
      initializationVector,
      { authTagLength: GCM_AUTH_TAG_BYTE_LENGTH }
    );
    cipherInstance.setAAD(aadBuffer);

    let encryptedContentBuffer = Buffer.concat([
      cipherInstance.update(plainTokenText, 'utf-8'),
      cipherInstance.final(),
    ]);
    let authenticationTagBuffer = cipherInstance.getAuthTag();

    let envelopeBuffer = Buffer.concat([
      headerBuffer,
      initializationVector,
      authenticationTagBuffer,
      encryptedContentBuffer,
    ]);

    return {
      encryptedBuffer: envelopeBuffer,
      encryptedBase64: envelopeBuffer.toString('base64'),
      keyVersion: this.activeKeyVersion,
    };
  }

  /**
   * Descifra y verifica la autenticidad e integridad de un sobre de token cifrado (`BYTEA` o Base64)
   * seleccionando automáticamente la versión de clave registrada en su cabecera.
   *
   * @param {Buffer | Uint8Array | string} encryptedPayload Bytes `BYTEA` de PostgreSQL o cadena Base64.
   * @param {string} [associatedContext] Contexto autenticado usado al cifrar (ej. `usuarioId`).
   * @param {number} [expectedKeyVersion] Versión esperada opcional (`conexiones_google.clave_version`).
   * @returns {string} Token original en texto plano si la verificación criptográfica GCM es exitosa.
   */
  public decryptToken(
    encryptedPayload: Buffer | Uint8Array | string,
    associatedContext?: string,
    expectedKeyVersion?: number
  ): string {
    let envelopeBuffer: Buffer;

    if (Buffer.isBuffer(encryptedPayload)) {
      envelopeBuffer = encryptedPayload;
    } else if (encryptedPayload instanceof Uint8Array) {
      envelopeBuffer = Buffer.from(encryptedPayload);
    } else if (
      typeof encryptedPayload === 'string' &&
      encryptedPayload.trim().length > 0
    ) {
      envelopeBuffer = Buffer.from(encryptedPayload.trim(), 'base64');
    } else {
      throw new TokenCipherError(
        'El payload cifrado del token está vacío o tiene un tipo inválido.',
        'MALFORMED_ENCRYPTED_ENVELOPE'
      );
    }

    if (envelopeBuffer.length < MINIMUM_ENVELOPE_BYTE_LENGTH) {
      throw new TokenCipherError(
        'El sobre cifrado del token está truncado o corrupto.',
        'MALFORMED_ENCRYPTED_ENVELOPE'
      );
    }

    let formatVersion = envelopeBuffer.readUInt8(0);
    if (formatVersion !== ENVELOPE_FORMAT_VERSION) {
      throw new TokenCipherError(
        `Versión de formato de sobre criptográfico no soportada (${formatVersion}).`,
        'UNSUPPORTED_ENVELOPE_VERSION'
      );
    }

    let embeddedKeyVersion = envelopeBuffer.readUInt16BE(1);
    if (
      expectedKeyVersion !== undefined &&
      embeddedKeyVersion !== expectedKeyVersion
    ) {
      throw new TokenCipherError(
        'La versión de clave del token cifrado no coincide con clave_version registrada.',
        'KEY_VERSION_MISMATCH'
      );
    }

    let matchingKeyBuffer = this.keyringByVersion.get(embeddedKeyVersion);
    if (!matchingKeyBuffer) {
      throw new TokenCipherError(
        `No existe en el llavero una clave configurada para clave_version=${embeddedKeyVersion}.`,
        'UNKNOWN_KEY_VERSION'
      );
    }

    let headerBuffer = envelopeBuffer.subarray(0, ENVELOPE_HEADER_BYTE_LENGTH);
    let ivStartOffset = ENVELOPE_HEADER_BYTE_LENGTH;
    let authTagStartOffset = ivStartOffset + GCM_IV_BYTE_LENGTH;
    let ciphertextStartOffset = authTagStartOffset + GCM_AUTH_TAG_BYTE_LENGTH;

    let initializationVector = envelopeBuffer.subarray(
      ivStartOffset,
      authTagStartOffset
    );
    let authenticationTagBuffer = envelopeBuffer.subarray(
      authTagStartOffset,
      ciphertextStartOffset
    );
    let ciphertextBuffer = envelopeBuffer.subarray(ciphertextStartOffset);

    let aadBuffer = this.buildAdditionalAuthenticatedData(
      headerBuffer,
      associatedContext
    );

    try {
      let decipherInstance = crypto.createDecipheriv(
        AES_GCM_ALGORITHM,
        matchingKeyBuffer,
        initializationVector,
        { authTagLength: GCM_AUTH_TAG_BYTE_LENGTH }
      );
      decipherInstance.setAAD(aadBuffer);
      decipherInstance.setAuthTag(authenticationTagBuffer);

      let decryptedBuffer = Buffer.concat([
        decipherInstance.update(ciphertextBuffer),
        decipherInstance.final(),
      ]);

      return decryptedBuffer.toString('utf-8');
    } catch {
      throw new TokenCipherError(
        'Falló la verificación de autenticidad o el descifrado del token OAuth (clave incorrecta o datos alterados).',
        'TOKEN_DECRYPTION_FAILED'
      );
    }
  }

  /**
   * Re-cifra un token previamente protegido con una versión antigua de clave utilizando
   * la versión activa actual (`activeKeyVersion`) y un nuevo IV aleatorio sin exponerlo fuera del servicio.
   *
   * @param {Buffer | Uint8Array | string} encryptedPayload Sobre cifrado con una versión anterior.
   * @param {string} [associatedContext] Contexto autenticado asociado al token (ej. `usuarioId`).
   * @returns {EncryptedTokenPayload} Nuevo sobre cifrado bajo `activeKeyVersion`.
   */
  public rotateEncryptedToken(
    encryptedPayload: Buffer | Uint8Array | string,
    associatedContext?: string
  ): EncryptedTokenPayload {
    let recoveredPlainToken = this.decryptToken(
      encryptedPayload,
      associatedContext
    );
    return this.encryptToken(recoveredPlainToken, associatedContext);
  }
}
