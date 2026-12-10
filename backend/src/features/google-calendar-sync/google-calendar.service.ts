import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import jwt from 'jsonwebtoken';
import {
  GOOGLE_CONNECTED_STATUS_TEXT,
  GOOGLE_DISCONNECTED_STATUS_TEXT,
  GOOGLE_PERMISSION_DENIED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
  GOOGLE_SYNC_COMPLETED_TEXT,
  GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
  GOOGLE_SYNC_FAILED_TEXT,
  GOOGLE_SYNC_PENDING_TEXT,
  GOOGLE_SYNC_SKIPPED_TEXT,
} from '../../shared/constants/app-constants';
import {
  GoogleApiConfiguration,
  GoogleApiConfigService,
} from '../../shared/config/google-api-config';
import { ApplicationError } from '../../shared/middlewares/error-handler';
import { DEFAULT_JWT_SECRET } from '../../shared/middlewares/auth-jwt';
import { TokenCipherService } from '../../shared/security/token-cipher';
import {
  BulkCalendarScheduleResultDto,
  CalendarEventUpsertInput,
  CalendarSyncStateCode,
  GoogleConnectionStateLabel,
  GoogleConnectionStatusDto,
  OAuthPkceStatePayload,
  ReservationSyncDispatchFeedbackDto,
  StudentReservationCalendarItemDto,
} from './google-calendar.dto';
import {
  classifyGoogleApiError,
  GoogleApisCalendarGateway,
  GoogleCalendarExternalGateway,
} from './google-calendar.gateway';
import { GoogleCalendarLinksHelper } from './google-calendar-links.helper';
import {
  GoogleCalendarQuery,
  PendingOutboxTaskRow,
} from './google-calendar.query';

export const OAUTH_STATE_TOKEN_EXPIRATION = '10m';
export const OAUTH_STATE_PURPOSE_CLAIM = 'GOOGLE_CALENDAR_OAUTH_PKCE';
export const PERMISSIONS_DISCLOSURE_TEXT =
  'UNAL-SPACE solicita únicamente permiso para crear y gestionar un calendario secundario propio llamado "UNAL-SPACE" (calendar.app.created) y leer tu correo electrónico vinculado, sin acceder ni modificar tus demás calendarios personales.';

interface SignedStateJwtClaims extends OAuthPkceStatePayload {
  purpose: string;
}

/**
 * Servicio de dominio del Slice `google-calendar-sync` (REQ-03 / HU-003 / SCRUM-5).
 * Orquesta el flujo OAuth 2.0 con PKCE, el cifrado de `refresh_token` con AES-256-GCM (T04),
 * el Worker asíncrono del patrón Outbox con backoff exponencial y las alternativas sin conexión (.ics / enlace).
 */
export class GoogleCalendarService {
  private readonly calendarQuery: GoogleCalendarQuery;
  private readonly calendarGateway: GoogleCalendarExternalGateway;
  private readonly tokenCipher: TokenCipherService;
  private readonly configurationProvider: () => GoogleApiConfiguration;
  private backgroundWorkerTimer: NodeJS.Timeout | null = null;
  private isBatchProcessingInProgress: boolean = false;

  /**
   * Construye una instancia de `GoogleCalendarService` con dependencias inyectables para producción y pruebas.
   *
   * @param {{
   *   calendarQuery?: GoogleCalendarQuery;
   *   calendarGateway?: GoogleCalendarExternalGateway;
   *   tokenCipher?: TokenCipherService;
   *   configurationProvider?: () => GoogleApiConfiguration;
   * }} [dependencies] Dependencias opcionales del servicio.
   */
  constructor(
    dependencies: {
      calendarQuery?: GoogleCalendarQuery;
      calendarGateway?: GoogleCalendarExternalGateway;
      tokenCipher?: TokenCipherService;
      configurationProvider?: () => GoogleApiConfiguration;
    } = {}
  ) {
    this.configurationProvider =
      dependencies.configurationProvider ||
      (() => GoogleApiConfigService.loadConfiguration());
    this.calendarQuery =
      dependencies.calendarQuery || new GoogleCalendarQuery();
    this.calendarGateway =
      dependencies.calendarGateway ||
      new GoogleApisCalendarGateway(this.configurationProvider);
    this.tokenCipher =
      dependencies.tokenCipher || TokenCipherService.fromEnvironment();
  }

  /**
   * Genera un par criptográfico PKCE (`codeVerifier` y `codeChallenge` SHA-256 en Base64URL) conforme a RFC 7636.
   *
   * @returns {{ codeVerifier: string; codeChallenge: string }} Par PKCE para proteger el canje del código OAuth.
   */
  public generatePkceChallengePair(): {
    codeVerifier: string;
    codeChallenge: string;
  } {
    let codeVerifier = crypto.randomBytes(32).toString('base64url');
    let codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    return { codeVerifier, codeChallenge };
  }

  /**
   * Firma un parámetro `state` anti-CSRF de corta duración que encapsula el `usuarioId` y `codeVerifier` PKCE.
   *
   * @param {OAuthPkceStatePayload} statePayload Datos de sesión OAuth a proteger.
   * @returns {string} Token JWT firmado para enviar en el parámetro `state` a Google.
   */
  public signOAuthStateToken(statePayload: OAuthPkceStatePayload): string {
    let signingSecret = process.env.JWT_SECRET || DEFAULT_JWT_SECRET;
    let claimsToSign: SignedStateJwtClaims = {
      ...statePayload,
      purpose: OAUTH_STATE_PURPOSE_CLAIM,
    };
    return jwt.sign(claimsToSign, signingSecret, {
      expiresIn: OAUTH_STATE_TOKEN_EXPIRATION,
    });
  }

  /**
   * Verifica la firma y vigencia del parámetro `state` recibido en el callback OAuth 2.0 contra ataques CSRF.
   *
   * @param {string} stateToken Token recibido desde Google en `req.query.state`.
   * @returns {OAuthPkceStatePayload} Payload verificado con `usuarioId` y `codeVerifier`.
   */
  public verifyOAuthStateToken(stateToken: string): OAuthPkceStatePayload {
    try {
      let signingSecret = process.env.JWT_SECRET || DEFAULT_JWT_SECRET;
      let decodedClaims = jwt.verify(
        stateToken,
        signingSecret
      ) as SignedStateJwtClaims;

      if (
        decodedClaims.purpose !== OAUTH_STATE_PURPOSE_CLAIM ||
        !decodedClaims.usuarioId ||
        !decodedClaims.codeVerifier
      ) {
        throw new Error('Reclamaciones de state OAuth inválidas.');
      }

      return {
        usuarioId: decodedClaims.usuarioId,
        codeVerifier: decodedClaims.codeVerifier,
        nonce: decodedClaims.nonce,
      };
    } catch {
      throw new ApplicationError(
        'La sesión de autorización con Google expiró o no es válida. Intenta conectar tu cuenta nuevamente.',
        400,
        'INVALID_OAUTH_STATE'
      );
    }
  }

  /**
   * Traduce el código ENUM `estado_conexion_google` al texto exacto exigido por HU-003.
   *
   * @param {'CONECTADA' | 'RECONEXION_REQUERIDA' | 'DESCONECTADA'} stateCode Estado almacenado en PostgreSQL.
   * @returns {GoogleConnectionStateLabel} Etiqueta visible en la interfaz.
   */
  public formatConnectionStatusLabel(
    stateCode: 'CONECTADA' | 'RECONEXION_REQUERIDA' | 'DESCONECTADA'
  ): GoogleConnectionStateLabel {
    if (stateCode === 'CONECTADA') {
      return GOOGLE_CONNECTED_STATUS_TEXT;
    }
    if (stateCode === 'RECONEXION_REQUERIDA') {
      return GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT;
    }
    return GOOGLE_DISCONNECTED_STATUS_TEXT;
  }

  /**
   * Traduce el estado de sincronización de una cita individual al texto exacto exigido por HU-003.
   *
   * @param {CalendarSyncStateCode} syncState Estado de sincronización de la reserva.
   * @returns {string} Texto descriptivo para mostrar junto a la cita en la interfaz.
   */
  public formatReservationSyncLabel(syncState: CalendarSyncStateCode): string {
    switch (syncState) {
      case 'SINCRONIZADA':
        return GOOGLE_SYNC_COMPLETED_TEXT;
      case 'PENDIENTE':
        return GOOGLE_SYNC_PENDING_TEXT;
      case 'ERROR':
        return GOOGLE_SYNC_FAILED_TEXT;
      case 'RECONEXION_REQUERIDA':
        return GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT;
      case 'OMITIDA':
        return GOOGLE_SYNC_SKIPPED_TEXT;
      default:
        return 'Sin sincronización automática (usa "Agregar a mi calendario")';
    }
  }

  /**
   * Consulta el estado actual de vinculación con Google Calendar para un estudiante autenticado (HU-003 CA #1, #5 y Error #2).
   *
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<GoogleConnectionStatusDto>} Estado detallado de conexión y divulgación de permisos.
   */
  public async getConnectionStatusForStudent(
    usuarioId: string
  ): Promise<GoogleConnectionStatusDto> {
    let configuration = this.configurationProvider();
    let storedConnection =
      await this.calendarQuery.findConnectionByUserId(usuarioId);

    if (!storedConnection || storedConnection.estado === 'DESCONECTADA') {
      return {
        estadoCodigo: 'DESCONECTADA',
        estadoTexto: GOOGLE_DISCONNECTED_STATUS_TEXT,
        googleEmail: null,
        calendarioId: null,
        calendarioNombre: configuration.calendarAppName,
        scopesSolicitados: configuration.scopes,
        descripcionPermisos: PERMISSIONS_DISCLOSURE_TEXT,
        oauthConfiguradoEnServidor: configuration.isOAuthCredentialsConfigured,
        mensajeEstado: null,
        conectadoEn: null,
      };
    }

    let isReconnectRequired =
      storedConnection.estado === 'RECONEXION_REQUERIDA';

    return {
      estadoCodigo: storedConnection.estado,
      estadoTexto: this.formatConnectionStatusLabel(storedConnection.estado),
      googleEmail: storedConnection.googleEmail,
      calendarioId: storedConnection.calendarioId,
      calendarioNombre: configuration.calendarAppName,
      scopesSolicitados:
        storedConnection.scopesOtorgados.length > 0
          ? storedConnection.scopesOtorgados
          : configuration.scopes,
      descripcionPermisos: PERMISSIONS_DISCLOSURE_TEXT,
      oauthConfiguradoEnServidor: configuration.isOAuthCredentialsConfigured,
      mensajeEstado: isReconnectRequired
        ? GOOGLE_RECONNECT_REQUIRED_MESSAGE
        : null,
      conectadoEn: storedConnection.conectadoEn.toISOString(),
    };
  }

  /**
   * Inicia el flujo incremental OAuth 2.0 + PKCE construyendo la URL hacia la pantalla de consentimiento de Google.
   *
   * @param {string} usuarioId UUID del estudiante autenticado que pulsó "Conectar Google Calendar".
   * @returns {{ authorizationUrl: string; scopes: string[]; calendarName: string; descripcionPermisos: string }} Datos de redirección OAuth.
   */
  public initiateOAuthAuthorization(usuarioId: string): {
    authorizationUrl: string;
    scopes: string[];
    calendarName: string;
    descripcionPermisos: string;
  } {
    let configuration = GoogleApiConfigService.assertOAuthCredentialsConfigured(
      this.configurationProvider()
    );
    let { codeVerifier, codeChallenge } = this.generatePkceChallengePair();
    let stateToken = this.signOAuthStateToken({
      usuarioId,
      codeVerifier,
      nonce: crypto.randomBytes(12).toString('hex'),
    });

    let authorizationUrl = this.calendarGateway.generateAuthorizationUrl({
      stateToken,
      codeChallenge,
    });

    return {
      authorizationUrl,
      scopes: configuration.scopes,
      calendarName: configuration.calendarAppName,
      descripcionPermisos: PERMISSIONS_DISCLOSURE_TEXT,
    };
  }

  /**
   * Procesa el callback de retorno desde Google OAuth 2.0:
   * - Si el estudiante rechazó permisos (`access_denied`), redirige con estado `denied` para mostrar el mensaje exacto de HU-003 Error #1.
   * - Si autorizó, canjea el código con PKCE, cifra el `refresh_token` con AES-256-GCM (T04), crea el calendario secundario `"UNAL-SPACE"`,
   *   guarda la conexión activa y encola las citas futuras del estudiante.
   *
   * @param {{ code?: string; state?: string; error?: string }} callbackQuery Parámetros devueltos por Google.
   * @returns {Promise<{ redirectUrl: string; status: 'connected' | 'denied' | 'error'; message: string }>} URL de retorno al frontend.
   */
  public async completeOAuthCallback(callbackQuery: {
    code?: string;
    state?: string;
    error?: string;
  }): Promise<{
    redirectUrl: string;
    status: 'connected' | 'denied' | 'error';
    message: string;
  }> {
    let configuration = this.configurationProvider();
    let frontendBase = configuration.frontendAppUrl;

    if (callbackQuery.error) {
      let deniedUrl = `${frontendBase}/?googleCalendar=denied`;
      return {
        redirectUrl: deniedUrl,
        status: 'denied',
        message: GOOGLE_PERMISSION_DENIED_MESSAGE,
      };
    }

    if (!callbackQuery.code || !callbackQuery.state) {
      return {
        redirectUrl: `${frontendBase}/?googleCalendar=error`,
        status: 'error',
        message: ' Parámetros OAuth incompletos en la respuesta de Google.',
      };
    }

    try {
      let verifiedState = this.verifyOAuthStateToken(callbackQuery.state);
      let existingConnection = await this.calendarQuery.findConnectionByUserId(
        verifiedState.usuarioId
      );

      let exchangedTokens =
        await this.calendarGateway.exchangeAuthorizationCode({
          authorizationCode: callbackQuery.code,
          codeVerifier: verifiedState.codeVerifier,
        });

      let effectiveRefreshToken = exchangedTokens.refreshToken;
      if (!effectiveRefreshToken && existingConnection?.refreshTokenCifrado) {
        effectiveRefreshToken = this.tokenCipher.decryptToken(
          existingConnection.refreshTokenCifrado,
          verifiedState.usuarioId
        );
      }

      if (!effectiveRefreshToken) {
        return {
          redirectUrl: `${frontendBase}/?googleCalendar=error`,
          status: 'error',
          message:
            'Google no entregó un refresh_token válido. Intenta revocar el acceso previo y conectar nuevamente.',
        };
      }

      let secondaryCalendarId =
        await this.calendarGateway.ensureSecondaryCalendar(
          effectiveRefreshToken,
          existingConnection?.calendarioId
        );

      let encryptedTokenPayload = this.tokenCipher.encryptToken(
        effectiveRefreshToken,
        verifiedState.usuarioId
      );

      await this.calendarQuery.upsertActiveConnection({
        usuarioId: verifiedState.usuarioId,
        googleEmail:
          exchangedTokens.googleEmail ||
          existingConnection?.googleEmail ||
          null,
        calendarioId: secondaryCalendarId,
        refreshTokenCifrado: encryptedTokenPayload.encryptedBuffer,
        claveVersion: encryptedTokenPayload.keyVersion,
        scopesOtorgados: exchangedTokens.grantedScopes,
      });

      await this.calendarQuery.enqueueFutureReservationsOnConnect(
        verifiedState.usuarioId
      );

      this.triggerBackgroundBatchNonBlocking();

      return {
        redirectUrl: `${frontendBase}/?googleCalendar=connected`,
        status: 'connected',
        message: GOOGLE_CONNECTED_STATUS_TEXT,
      };
    } catch {
      return {
        redirectUrl: `${frontendBase}/?googleCalendar=error`,
        status: 'error',
        message: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
      };
    }
  }

  /**
   * Desconecta la cuenta de Google del estudiante: revoca el token en Google, borra el `refresh_token_cifrado`
   * en PostgreSQL (`fn_desconectar_google`), detiene nuevas sincronizaciones y conserva intactas las citas en UNAL-SPACE (HU-003 CA #5).
   *
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<GoogleConnectionStatusDto>} Nuevo estado `"No conectado"`.
   */
  public async disconnectStudentGoogleAccount(
    usuarioId: string
  ): Promise<GoogleConnectionStatusDto> {
    let existingConnection =
      await this.calendarQuery.findConnectionByUserId(usuarioId);

    if (existingConnection?.refreshTokenCifrado) {
      try {
        let decryptedRefreshToken = this.tokenCipher.decryptToken(
          existingConnection.refreshTokenCifrado,
          usuarioId
        );
        await this.calendarGateway.revokeRefreshToken(decryptedRefreshToken);
      } catch {
        // Aunque la clave haya rotado o el token ya esté revocado, siempre limpiamos la base de datos local.
      }
    }

    await this.calendarQuery.executeDisconnectFunction(usuarioId);
    return this.getConnectionStatusForStudent(usuarioId);
  }

  /**
   * Ejecuta una tarea individual de la cola Outbox (`CREAR`, `ACTUALIZAR` o `ELIMINAR`) contra Google Calendar API v3,
   * midiendo `duracion_ms`, registrando auditoría en `sincronizacion_calendario_log` y aplicando la máquina de estados
   * de reintentos exponenciales o reconexión requerida (HU-003 CA #2, #3, #4 y Errores #2–#6).
   *
   * @param {PendingOutboxTaskRow} outboxTask Tarea pendiente recuperada de PostgreSQL.
   * @returns {Promise<ReservationSyncDispatchFeedbackDto>} Resultado de la sincronización y mensaje Toast si hubo fallo transitorio.
   */
  public async executeSingleOutboxTask(
    outboxTask: PendingOutboxTaskRow
  ): Promise<ReservationSyncDispatchFeedbackDto> {
    let configuration = this.configurationProvider();
    let startTimeMs = performance.now();

    if (
      outboxTask.estadoConexion !== 'CONECTADA' ||
      !outboxTask.refreshTokenCifrado ||
      !outboxTask.calendarioId
    ) {
      await this.calendarQuery.markConnectionRequiresReconnection(
        outboxTask.conexionId,
        '401_missing_credentials'
      );
      return {
        sincronizacionEncolada: true,
        estadoSincronizacion: 'RECONEXION_REQUERIDA',
        textoUi: GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
        googleEventId: outboxTask.googleEventId,
        duracionMs: 0,
        advertenciaToast: GOOGLE_RECONNECT_REQUIRED_MESSAGE,
      };
    }

    let decryptedRefreshToken: string;
    try {
      decryptedRefreshToken = this.tokenCipher.decryptToken(
        outboxTask.refreshTokenCifrado,
        outboxTask.usuarioId,
        outboxTask.claveVersion
      );
    } catch {
      let elapsedCipherMs = Math.round(performance.now() - startTimeMs);
      await this.calendarQuery.insertSynchronizationLog({
        sincronizacionId: outboxTask.sincronizacionId,
        accion: outboxTask.accion,
        exitoso: false,
        httpStatus: null,
        errorCodigo: 'TOKEN_CIPHER_INVALID',
        mensaje:
          'No se pudo descifrar el refresh_token almacenado; se requiere reconexión.',
        duracionMs: elapsedCipherMs,
      });
      await this.calendarQuery.markConnectionRequiresReconnection(
        outboxTask.conexionId,
        'TOKEN_CIPHER_INVALID'
      );
      return {
        sincronizacionEncolada: true,
        estadoSincronizacion: 'RECONEXION_REQUERIDA',
        textoUi: GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
        googleEventId: outboxTask.googleEventId,
        duracionMs: elapsedCipherMs,
        advertenciaToast: GOOGLE_RECONNECT_REQUIRED_MESSAGE,
      };
    }

    let eventPayload: CalendarEventUpsertInput = {
      eventId: outboxTask.googleEventId,
      reservaId: outboxTask.reservaId,
      summary: outboxTask.tituloEvento,
      location: outboxTask.ubicacionEvento,
      description: GoogleCalendarLinksHelper.buildPrivacySafeEventDescription({
        reservaId: outboxTask.reservaId,
        espacioNombre: outboxTask.espacioNombre,
        espacioCodigo: outboxTask.espacioCodigo,
        ubicacionTexto: outboxTask.ubicacionEvento,
        disciplinaNombre: outboxTask.disciplinaNombre,
        fechaInicio: outboxTask.inicioEvento,
        fechaFin: outboxTask.finEvento,
        frontendBaseUrl: configuration.frontendAppUrl,
      }),
      startDateTimeRfc3339: GoogleCalendarLinksHelper.formatRfc3339Bogota(
        outboxTask.inicioEvento
      ),
      endDateTimeRfc3339: GoogleCalendarLinksHelper.formatRfc3339Bogota(
        outboxTask.finEvento
      ),
      timeZone: configuration.businessTimeZone,
      reminderMinutes: configuration.defaultReminderMinutes,
    };

    try {
      let gatewayResult: { httpStatus: number };

      if (outboxTask.accion === 'ELIMINAR') {
        gatewayResult = await this.calendarGateway.deleteEventIdempotent(
          decryptedRefreshToken,
          outboxTask.calendarioId,
          outboxTask.googleEventId
        );
      } else if (outboxTask.accion === 'ACTUALIZAR' && outboxTask.eventoExiste) {
        gatewayResult = await this.calendarGateway.patchOrRecreateEvent(
          decryptedRefreshToken,
          outboxTask.calendarioId,
          eventPayload
        );
      } else {
        gatewayResult = await this.calendarGateway.insertOrConfirmEvent(
          decryptedRefreshToken,
          outboxTask.calendarioId,
          eventPayload
        );
      }

      let elapsedMs = Math.round(performance.now() - startTimeMs);

      await this.calendarQuery.insertSynchronizationLog({
        sincronizacionId: outboxTask.sincronizacionId,
        accion: outboxTask.accion,
        exitoso: true,
        httpStatus: gatewayResult.httpStatus,
        errorCodigo: null,
        mensaje: `Operación ${outboxTask.accion} sincronizada exitosamente con Google Calendar.`,
        duracionMs: elapsedMs,
      });

      let versionMatched = await this.calendarQuery.markOutboxTaskSynchronized({
        sincronizacionId: outboxTask.sincronizacionId,
        expectedVersion: outboxTask.version,
        accionEjecutada: outboxTask.accion,
      });

      return {
        sincronizacionEncolada: true,
        estadoSincronizacion: versionMatched ? 'SINCRONIZADA' : 'PENDIENTE',
        textoUi: versionMatched
          ? GOOGLE_SYNC_COMPLETED_TEXT
          : GOOGLE_SYNC_PENDING_TEXT,
        googleEventId: outboxTask.googleEventId,
        duracionMs: elapsedMs,
        advertenciaToast: null,
      };
    } catch (caughtError) {
      let elapsedMs = Math.round(performance.now() - startTimeMs);
      let classifiedError = classifyGoogleApiError(caughtError);

      await this.calendarQuery.insertSynchronizationLog({
        sincronizacionId: outboxTask.sincronizacionId,
        accion: outboxTask.accion,
        exitoso: false,
        httpStatus: classifiedError.httpStatus,
        errorCodigo: classifiedError.errorCode,
        mensaje: classifiedError.safeMessage,
        duracionMs: elapsedMs,
      });

      if (classifiedError.category === 'AUTH_REVOKED') {
        await this.calendarQuery.markConnectionRequiresReconnection(
          outboxTask.conexionId,
          classifiedError.errorCode
        );
        return {
          sincronizacionEncolada: true,
          estadoSincronizacion: 'RECONEXION_REQUERIDA',
          textoUi: GOOGLE_RECONNECT_REQUIRED_STATUS_TEXT,
          googleEventId: outboxTask.googleEventId,
          duracionMs: elapsedMs,
          advertenciaToast: GOOGLE_RECONNECT_REQUIRED_MESSAGE,
        };
      }

      let effectiveMaxRetries =
        classifiedError.category === 'PERMANENT_ERROR'
          ? 1
          : configuration.syncMaxRetries;

      let assignedNextState =
        await this.calendarQuery.scheduleRetryOrMarkFailed({
          sincronizacionId: outboxTask.sincronizacionId,
          expectedVersion: outboxTask.version,
          currentAttempts: outboxTask.intentos,
          maxRetries: effectiveMaxRetries,
          baseRetrySeconds: configuration.syncBaseRetrySeconds,
          errorCodigo: classifiedError.errorCode,
          errorMensaje: classifiedError.safeMessage,
        });

      let toastMessageForUser =
        classifiedError.category === 'TRANSIENT_NETWORK_OR_SERVER'
          ? GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE
          : null;

      return {
        sincronizacionEncolada: true,
        estadoSincronizacion: assignedNextState,
        textoUi: this.formatReservationSyncLabel(assignedNextState),
        googleEventId: outboxTask.googleEventId,
        duracionMs: elapsedMs,
        advertenciaToast: toastMessageForUser,
      };
    }
  }

  /**
   * Intenta despachar de inmediato la tarea Outbox asociada a una reserva recién creada, reprogramada o cancelada,
   * garantizando independencia total: ningún fallo de Google puede revertir ni hacer fallar la operación en UNAL-SPACE.
   *
   * @param {string} reservaId UUID de la cita modificada en PostgreSQL.
   * @returns {Promise<ReservationSyncDispatchFeedbackDto>} Estado resultante de sincronización para informar a la UI.
   */
  public async dispatchReservationSyncBestEffort(
    reservaId: string
  ): Promise<ReservationSyncDispatchFeedbackDto> {
    try {
      let pendingTask =
        await this.calendarQuery.findOutboxTaskByReservationId(reservaId);

      if (!pendingTask) {
        return {
          sincronizacionEncolada: false,
          estadoSincronizacion: 'SIN_CONEXION',
          textoUi: this.formatReservationSyncLabel('SIN_CONEXION'),
          googleEventId: null,
          duracionMs: null,
          advertenciaToast: null,
        };
      }

      if (pendingTask.estadoSincronizacion !== 'PENDIENTE') {
        return {
          sincronizacionEncolada: true,
          estadoSincronizacion: pendingTask.estadoSincronizacion,
          textoUi: this.formatReservationSyncLabel(
            pendingTask.estadoSincronizacion
          ),
          googleEventId: pendingTask.googleEventId,
          duracionMs: null,
          advertenciaToast: null,
        };
      }

      return await this.executeSingleOutboxTask(pendingTask);
    } catch {
      return {
        sincronizacionEncolada: true,
        estadoSincronizacion: 'PENDIENTE',
        textoUi: GOOGLE_SYNC_PENDING_TEXT,
        googleEventId: null,
        duracionMs: null,
        advertenciaToast: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
      };
    }
  }

  /**
   * Procesa un lote de sincronizaciones pendientes vencidas (`proximo_reintento_en <= NOW()`).
   *
   * @param {number} [batchLimit] Límite de citas por barrido (por defecto 20).
   * @returns {Promise<number>} Cantidad de tareas procesadas en este ciclo.
   */
  public async processDuePendingOutboxBatch(
    batchLimit: number = 20
  ): Promise<number> {
    if (this.isBatchProcessingInProgress) {
      return 0;
    }

    this.isBatchProcessingInProgress = true;
    try {
      let dueTasks =
        await this.calendarQuery.fetchDuePendingOutboxTasks(batchLimit);
      for (let taskItem of dueTasks) {
        await this.executeSingleOutboxTask(taskItem);
      }
      return dueTasks.length;
    } finally {
      this.isBatchProcessingInProgress = false;
    }
  }

  /**
   * Dispara un barrido asíncrono en segundo plano sin bloquear el hilo de respuesta HTTP actual.
   *
   * @returns {void}
   */
  public triggerBackgroundBatchNonBlocking(): void {
    setImmediate(() => {
      this.processDuePendingOutboxBatch().catch(() => undefined);
    });
  }

  /**
   * Inicia el temporizador periódico del Worker Outbox en segundo plano para procesar reintentos con espera exponencial.
   *
   * @returns {void}
   */
  public startBackgroundOutboxWorker(): void {
    if (this.backgroundWorkerTimer) {
      return;
    }
    let intervalMs = this.configurationProvider().syncWorkerIntervalMs;
    this.backgroundWorkerTimer = setInterval(() => {
      this.processDuePendingOutboxBatch().catch(() => undefined);
    }, intervalMs);
    this.backgroundWorkerTimer.unref();
  }

  /**
   * Detiene el temporizador periódico del Worker Outbox.
   *
   * @returns {void}
   */
  public stopBackgroundOutboxWorker(): void {
    if (this.backgroundWorkerTimer) {
      clearInterval(this.backgroundWorkerTimer);
      this.backgroundWorkerTimer = null;
    }
  }

  /**
   * Reintenta manualmente la sincronización de una cita específica a solicitud del estudiante (botón "Reintentar", HU-003 Error #6).
   *
   * @param {string} reservaId UUID de la cita a reintentar.
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<ReservationSyncDispatchFeedbackDto>} Nuevo estado tras ejecutar el reintento inmediato.
   */
  public async retryReservationSynchronization(
    reservaId: string,
    usuarioId: string
  ): Promise<ReservationSyncDispatchFeedbackDto> {
    let wasEnqueued = await this.calendarQuery.resetSyncTaskForManualRetry(
      reservaId,
      usuarioId
    );

    if (!wasEnqueued) {
      throw new ApplicationError(
        'Para sincronizar automáticamente esta cita debes tener tu cuenta de Google Calendar conectada y ser el titular de la reserva.',
        400,
        'SYNC_RETRY_NOT_AVAILABLE'
      );
    }

    return this.dispatchReservationSyncBestEffort(reservaId);
  }

  /**
   * [T07 / SCRUM-12] Indica si una cita puede enviarse a Google Calendar con el botón "Agendar en Google Calendar":
   * la reserva sigue activa, aún no termina y no está ya sincronizada ni en proceso.
   *
   * @param {string} estadoReserva Estado de la reserva en UNAL-SPACE.
   * @param {Date} fechaFin Fin de la cita.
   * @param {CalendarSyncStateCode} syncState Estado actual de sincronización.
   * @param {Date} [referenceNow] Fecha de referencia (inyectable para pruebas).
   * @returns {boolean} `true` si la cita se puede agendar en Google Calendar.
   */
  public static isReservationSchedulable(
    estadoReserva: string,
    fechaFin: Date,
    syncState: CalendarSyncStateCode,
    referenceNow: Date = new Date()
  ): boolean {
    let isActiveReservation =
      estadoReserva === 'PENDIENTE' || estadoReserva === 'CONFIRMADA';
    let isUpcoming = fechaFin.getTime() > referenceNow.getTime();
    let isNotYetInGoogle = syncState !== 'SINCRONIZADA';
    return isActiveReservation && isUpcoming && isNotYetInGoogle;
  }

  /**
   * [T07 / SCRUM-12] Botón "Agendar todas en Google Calendar": encola todas las citas activas y futuras del estudiante
   * que aún no están en su calendario (`fn_resincronizar_citas`) y las despacha de inmediato una por una.
   * Las que Google no acepte en este momento quedan "Pendiente" y el worker Outbox las reintenta.
   *
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<BulkCalendarScheduleResultDto>} Conteo de citas encoladas, sincronizadas y pendientes.
   */
  public async scheduleAllReservationsInGoogleCalendar(
    usuarioId: string
  ): Promise<BulkCalendarScheduleResultDto> {
    let existingConnection =
      await this.calendarQuery.findConnectionByUserId(usuarioId);

    if (!existingConnection || existingConnection.estado !== 'CONECTADA') {
      throw new ApplicationError(
        'Conecta tu cuenta de Google Calendar para agendar automáticamente tus citas.',
        400,
        'GOOGLE_NOT_CONNECTED'
      );
    }

    let totalEncoladas =
      await this.calendarQuery.enqueueFutureReservationsOnConnect(usuarioId);

    let studentReservations =
      await this.calendarQuery.findStudentReservationsWithSyncStatus(usuarioId);
    let pendingReservationIds = studentReservations
      .filter((row) => row.estadoSincronizacion === 'PENDIENTE')
      .map((row) => row.reservaId);

    let totalSincronizadas = 0;
    let requiereReconexion = false;
    for (let reservaId of pendingReservationIds) {
      let dispatchFeedback =
        await this.dispatchReservationSyncBestEffort(reservaId);
      if (dispatchFeedback.estadoSincronizacion === 'SINCRONIZADA') {
        totalSincronizadas += 1;
      } else if (
        dispatchFeedback.estadoSincronizacion === 'RECONEXION_REQUERIDA'
      ) {
        requiereReconexion = true;
      }
    }

    let totalPendientes = pendingReservationIds.length - totalSincronizadas;
    let mensaje = requiereReconexion
      ? GOOGLE_RECONNECT_REQUIRED_MESSAGE
      : pendingReservationIds.length === 0
        ? 'Todas tus citas ya están en Google Calendar.'
        : totalPendientes === 0
          ? `Se agendaron ${totalSincronizadas} cita(s) en tu Google Calendar.`
          : `Se agendaron ${totalSincronizadas} cita(s); ${totalPendientes} quedaron pendientes y se reintentarán automáticamente.`;

    return {
      totalEncoladas,
      totalSincronizadas,
      totalPendientes,
      requiereReconexion,
      mensaje,
    };
  }

  /**
   * Obtiene las citas activas del estudiante junto con su estado de sincronización en Google Calendar,
   * URL precargada "Agregar a Google Calendar" y URL de descarga `.ics` (HU-003 CA #2, #6 y Error #6).
   *
   * @param {string} usuarioId UUID del estudiante autenticado.
   * @returns {Promise<StudentReservationCalendarItemDto[]>} Lista de citas listas para renderizar en el frontend.
   */
  public async getStudentReservationsWithCalendarSync(
    usuarioId: string
  ): Promise<StudentReservationCalendarItemDto[]> {
    let configuration = this.configurationProvider();
    let reservationRows =
      await this.calendarQuery.findStudentReservationsWithSyncStatus(usuarioId);

    return reservationRows.map((row) => {
      let resolvedSyncState: CalendarSyncStateCode =
        row.estadoSincronizacion || 'SIN_CONEXION';
      let deterministicEventId =
        row.googleEventId ||
        GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(
          row.reservaId
        );

      let templateUrl =
        GoogleCalendarLinksHelper.buildGoogleCalendarTemplateUrl({
          reservaId: row.reservaId,
          espacioNombre: row.espacioNombre,
          espacioCodigo: row.espacioCodigo,
          ubicacionTexto: row.ubicacionEvento,
          disciplinaNombre: row.disciplinaNombre,
          fechaInicio: row.fechaInicio,
          fechaFin: row.fechaFin,
          reminderMinutes: configuration.defaultReminderMinutes,
          frontendBaseUrl: configuration.frontendAppUrl,
        });

      return {
        reservaId: row.reservaId,
        espacioId: row.espacioId,
        espacioCodigo: row.espacioCodigo,
        espacioNombre: row.espacioNombre,
        ubicacionEvento: row.ubicacionEvento,
        disciplinaNombre: row.disciplinaNombre,
        estadoReserva: row.estadoReserva,
        fechaLocal: row.fechaLocal,
        horaInicioLocal: row.horaInicioLocal,
        horaFinLocal: row.horaFinLocal,
        inicioIso: row.fechaInicio.toISOString(),
        finIso: row.fechaFin.toISOString(),
        googleEventId: deterministicEventId,
        estadoSincronizacion: resolvedSyncState,
        textoSincronizacionUi:
          row.textoUi || this.formatReservationSyncLabel(resolvedSyncState),
        intentos: row.intentos ?? 0,
        ultimoErrorMensaje: row.ultimoErrorMensaje,
        sincronizadoEn: row.sincronizadoEn
          ? row.sincronizadoEn.toISOString()
          : null,
        puedeReintentar:
          resolvedSyncState === 'ERROR' || resolvedSyncState === 'PENDIENTE',
        puedeAgendarEnGoogle: GoogleCalendarService.isReservationSchedulable(
          row.estadoReserva,
          row.fechaFin,
          resolvedSyncState
        ),
        googleCalendarTemplateUrl: templateUrl,
        icsDownloadUrl: `/api/google-calendar/reservations/${row.reservaId}/ics`,
      };
    });
  }

  /**
   * Genera el archivo descargable `.ics` (RFC 5545) de cualquier cita agendada en UNAL-SPACE,
   * disponible sin necesidad de conectar ni otorgar permisos sobre la cuenta de Google (HU-003 CA #6).
   *
   * @param {string} reservaId UUID de la cita agendada.
   * @returns {Promise<{ fileName: string; icsContent: string }>} Nombre sugerido y contenido RFC 5545 del archivo `.ics`.
   */
  public async generateReservationIcsFile(
    reservaId: string
  ): Promise<{ fileName: string; icsContent: string }> {
    let configuration = this.configurationProvider();
    let reservationData =
      await this.calendarQuery.findReservationForCalendarExport(reservaId);

    if (!reservationData) {
      throw new ApplicationError(
        'La cita solicitada no existe en UNAL-SPACE.',
        404,
        'RESERVATION_NOT_FOUND'
      );
    }

    let icsContent = GoogleCalendarLinksHelper.buildIcsCalendarFileContent({
      reservaId: reservationData.reservaId,
      espacioNombre: reservationData.espacioNombre,
      espacioCodigo: reservationData.espacioCodigo,
      ubicacionTexto: reservationData.ubicacionTexto,
      disciplinaNombre: reservationData.disciplinaNombre,
      fechaInicio: reservationData.fechaInicio,
      fechaFin: reservationData.fechaFin,
      reminderMinutes: configuration.defaultReminderMinutes,
      frontendBaseUrl: configuration.frontendAppUrl,
    });

    let sanitizedCode = reservationData.espacioCodigo
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '');
    let shortId = reservationData.reservaId.slice(0, 8);

    return {
      fileName: `cita-unal-space-${sanitizedCode}-${shortId}.ics`,
      icsContent,
    };
  }
}

export const GOOGLE_CALENDAR_SERVICE_INSTANCE = new GoogleCalendarService();
