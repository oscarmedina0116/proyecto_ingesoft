import { Router, Request, Response, NextFunction } from 'express';
import { JwtAuthMiddleware } from '../../shared/middlewares/auth-jwt';
import {
  OAUTH_CALLBACK_QUERY_SCHEMA,
  RESERVATION_ID_PARAMS_SCHEMA,
} from './google-calendar.dto';
import {
  GOOGLE_CALENDAR_SERVICE_INSTANCE,
  GoogleCalendarService,
} from './google-calendar.service';

export const DEFAULT_DEMO_STUDENT_ID =
  'c0000000-0000-4ccc-cccc-000000000001';

/**
 * Controlador HTTP del Vertical Slice `google-calendar-sync` (REQ-03 / HU-003 / SCRUM-5).
 * Expone los endpoints OAuth 2.0 + PKCE, gestión de conexión, consulta de citas sincronizadas,
 * reintentos manuales y descarga universal `.ics` sin permisos OAuth.
 */
export class GoogleCalendarController {
  public readonly router: Router;
  private readonly calendarService: GoogleCalendarService;

  /**
   * Inicializa el controlador del slice `google-calendar-sync`.
   *
   * @param {GoogleCalendarService} [calendarService] Instancia del servicio de sincronización con Google Calendar.
   */
  constructor(
    calendarService: GoogleCalendarService = GOOGLE_CALENDAR_SERVICE_INSTANCE
  ) {
    this.calendarService = calendarService;
    this.router = Router();
    this.registerRoutes();
  }

  /**
   * Registra las rutas HTTP del slice aplicando `JwtAuthMiddleware` en las rutas autenticadas
   * y dejando el callback OAuth protegido mediante el token `state` firmado + PKCE.
   *
   * @returns {void}
   */
  private registerRoutes(): void {
    this.router.get(
      '/oauth/callback',
      this.handleGoogleOAuthCallback.bind(this)
    );

    this.router.get(
      '/reservations/:reservaId/ics',
      this.downloadReservationIcs.bind(this)
    );

    this.router.get(
      '/status',
      JwtAuthMiddleware.authenticateRequest,
      this.getStudentConnectionStatus.bind(this)
    );

    this.router.post(
      '/oauth/authorize',
      JwtAuthMiddleware.authenticateRequest,
      this.startGoogleOAuthFlow.bind(this)
    );

    this.router.post(
      '/disconnect',
      JwtAuthMiddleware.authenticateRequest,
      this.disconnectGoogleAccount.bind(this)
    );

    this.router.get(
      '/reservations',
      JwtAuthMiddleware.authenticateRequest,
      this.listStudentSyncedReservations.bind(this)
    );

    this.router.post(
      '/reservations/schedule-all',
      JwtAuthMiddleware.authenticateRequest,
      this.scheduleAllReservations.bind(this)
    );

    this.router.post(
      '/reservations/:reservaId/retry',
      JwtAuthMiddleware.authenticateRequest,
      this.retrySingleReservationSync.bind(this)
    );
  }

  /**
   * GET `/api/google-calendar/status`: Retorna el estado de conexión con Google Calendar del estudiante activo.
   *
   * @param {Request} expressRequest Petición HTTP autenticada con JWT institucional.
   * @param {Response} expressResponse Respuesta HTTP JSON.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async getStudentConnectionStatus(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let connectionStatus =
        await this.calendarService.getConnectionStatusForStudent(
          currentUsuarioId
        );

      expressResponse.status(200).json({
        success: true,
        data: connectionStatus,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * POST `/api/google-calendar/oauth/authorize`: Genera la URL de autorización OAuth 2.0 con PKCE y `state`.
   *
   * @param {Request} expressRequest Petición HTTP autenticada del estudiante.
   * @param {Response} expressResponse Respuesta HTTP con `authorizationUrl` y permisos solicitados.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async startGoogleOAuthFlow(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let authorizationPayload =
        this.calendarService.initiateOAuthAuthorization(currentUsuarioId);

      expressResponse.status(200).json({
        success: true,
        data: authorizationPayload,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * GET `/api/google-calendar/oauth/callback`: Recibe el redireccionamiento de Google tras autorizar o denegar permisos.
   *
   * @param {Request} expressRequest Petición HTTP con `code`, `state` o `error`.
   * @param {Response} expressResponse Redirección HTTP 302 hacia el frontend con el resultado.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async handleGoogleOAuthCallback(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let parsedQuery = OAUTH_CALLBACK_QUERY_SCHEMA.parse(expressRequest.query);
      let callbackOutcome =
        await this.calendarService.completeOAuthCallback(parsedQuery);

      expressResponse.redirect(302, callbackOutcome.redirectUrl);
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * POST `/api/google-calendar/disconnect`: Revoca el acceso OAuth y desconecta la cuenta de Google del estudiante.
   *
   * @param {Request} expressRequest Petición HTTP autenticada.
   * @param {Response} expressResponse Respuesta JSON con el nuevo estado `"No conectado"`.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async disconnectGoogleAccount(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let disconnectedStatus =
        await this.calendarService.disconnectStudentGoogleAccount(
          currentUsuarioId
        );

      expressResponse.status(200).json({
        success: true,
        data: disconnectedStatus,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * GET `/api/google-calendar/reservations`: Lista las citas activas del estudiante con su estado de sincronización,
   * opción de reintento y enlaces alternativos sin cuenta conectada ("Agregar a mi calendario" / `.ics`).
   *
   * @param {Request} expressRequest Petición HTTP autenticada.
   * @param {Response} expressResponse Respuesta JSON con la lista de citas enriquecidas.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async listStudentSyncedReservations(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let syncedReservations =
        await this.calendarService.getStudentReservationsWithCalendarSync(
          currentUsuarioId
        );

      expressResponse.status(200).json({
        success: true,
        data: syncedReservations,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * POST `/api/google-calendar/reservations/:reservaId/retry`: Reintenta sincronizar manualmente una cita fallida o pendiente.
   *
   * @param {Request} expressRequest Petición HTTP con `:reservaId`.
   * @param {Response} expressResponse Respuesta JSON con el nuevo estado de sincronización.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async retrySingleReservationSync(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let { reservaId } = RESERVATION_ID_PARAMS_SCHEMA.parse(
        expressRequest.params
      );
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let retryFeedback =
        await this.calendarService.retryReservationSynchronization(
          reservaId,
          currentUsuarioId
        );

      expressResponse.status(200).json({
        success: true,
        data: retryFeedback,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * POST `/api/google-calendar/reservations/schedule-all` ([T07 / SCRUM-12]): agenda en Google Calendar
   * todas las citas activas y futuras del estudiante que aún no están sincronizadas.
   *
   * @param {Request} expressRequest Petición HTTP autenticada del estudiante.
   * @param {Response} expressResponse Respuesta HTTP con el conteo de citas agendadas y pendientes.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async scheduleAllReservations(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let currentUsuarioId =
        expressRequest.institutionalUser?.usuarioId || DEFAULT_DEMO_STUDENT_ID;
      let bulkResult =
        await this.calendarService.scheduleAllReservationsInGoogleCalendar(
          currentUsuarioId
        );

      expressResponse.status(200).json({
        success: true,
        data: bulkResult,
      });
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }

  /**
   * GET `/api/google-calendar/reservations/:reservaId/ics`: Descarga el archivo universal `.ics` (RFC 5545) de una cita.
   *
   * @param {Request} expressRequest Petición HTTP con `:reservaId`.
   * @param {Response} expressResponse Archivo `text/calendar` descargable.
   * @param {NextFunction} nextMiddleware Delegación al manejador global de errores.
   * @returns {Promise<void>}
   */
  public async downloadReservationIcs(
    expressRequest: Request,
    expressResponse: Response,
    nextMiddleware: NextFunction
  ): Promise<void> {
    try {
      let { reservaId } = RESERVATION_ID_PARAMS_SCHEMA.parse(
        expressRequest.params
      );
      let generatedIcs =
        await this.calendarService.generateReservationIcsFile(reservaId);

      expressResponse.setHeader(
        'Content-Type',
        'text/calendar; charset=utf-8'
      );
      expressResponse.setHeader(
        'Content-Disposition',
        `attachment; filename="${generatedIcs.fileName}"`
      );
      expressResponse.status(200).send(generatedIcs.icsContent);
    } catch (caughtError) {
      nextMiddleware(caughtError);
    }
  }
}
