import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { GlobalErrorHandler } from '../../shared/middlewares/error-handler';
import { GoogleCalendarController } from './google-calendar.controller';
import type { GoogleCalendarService } from './google-calendar.service';

/**
 * [Entrega 2 · Controlador] Cómo la capa HTTP del flujo de HU-003 arma la respuesta.
 * Sin servidor, sin base de datos y sin Google: el servicio es un stub.
 */

const STUDENT = {
  usuarioId: 'c0000000-0000-4ccc-cccc-000000000001',
  correo: 'carodriguezm@unal.edu.co',
};

function fakeResponse() {
  let res = {
    statusCode: 0,
    body: undefined as unknown,
    location: undefined as string | undefined,
    headersSent: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    redirect(code: number, url: string) {
      this.statusCode = code;
      this.location = url;
      return this;
    },
  };
  return res;
}

function fakeRequest(overrides: Partial<Request> = {}): Request {
  return {
    params: {},
    query: {},
    body: {},
    path: '/api/google-calendar',
    method: 'POST',
    institutionalUser: STUDENT,
    ...overrides,
  } as unknown as Request;
}

describe('[Entrega 2] GoogleCalendarController arma la respuesta HTTP', () => {
  it('éxito: POST /oauth/authorize responde 200 con { success: true, data } del servicio', async () => {
    // Arrange: el servicio devuelve la URL de consentimiento.
    let authorizationPayload = {
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=x',
      scopes: ['https://www.googleapis.com/auth/calendar.app.created'],
      calendarName: 'UNAL-SPACE',
      descripcionPermisos: 'Solo el calendario UNAL-SPACE',
    };
    let service = {
      initiateOAuthAuthorization: vi.fn(() => authorizationPayload),
    } as unknown as GoogleCalendarService;
    let controller = new GoogleCalendarController(service);
    let res = fakeResponse();
    let next = vi.fn();

    // Act
    await controller.startGoogleOAuthFlow(fakeRequest(), res as unknown as Response, next);

    // Assert: código, cuerpo y que se usó el estudiante del token.
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: authorizationPayload });
    expect(service.initiateOAuthAuthorization).toHaveBeenCalledWith(STUDENT.usuarioId);
    expect(next).not.toHaveBeenCalled();
  });

  it('rechazo (Escenario 7): el callback con error=access_denied se traduce en un 302 al frontend con googleCalendar=denied', async () => {
    // Arrange: Google regresa sin código porque el estudiante negó el permiso.
    let service = {
      completeOAuthCallback: vi.fn(async () => ({
        redirectUrl: 'http://localhost:5173/?googleCalendar=denied',
        status: 'denied',
        message: 'No se conectó tu Google Calendar porque no autorizaste el acceso.',
      })),
    } as unknown as GoogleCalendarService;
    let controller = new GoogleCalendarController(service);
    let res = fakeResponse();

    // Act
    await controller.handleGoogleOAuthCallback(
      fakeRequest({ method: 'GET', query: { error: 'access_denied' } as Request['query'] }),
      res as unknown as Response,
      vi.fn()
    );

    // Assert: redirección 302 y el parámetro que el frontend convierte en el mensaje del Escenario 7.
    expect(res.statusCode).toBe(302);
    expect(res.location).toBe('http://localhost:5173/?googleCalendar=denied');
    expect(service.completeOAuthCallback).toHaveBeenCalledWith({ error: 'access_denied' });
  });

  it('rechazo: un reservaId que no es UUID nunca llega al servicio y termina en 400 VALIDATION_ERROR', async () => {
    // Arrange
    let service = {
      retryReservationSynchronization: vi.fn(),
    } as unknown as GoogleCalendarService;
    let controller = new GoogleCalendarController(service);
    let req = fakeRequest({ params: { reservaId: 'no-es-un-uuid' } as Request['params'] });
    let res = fakeResponse();
    let forwarded: unknown;
    let next = vi.fn((error: unknown) => {
      forwarded = error;
    }) as unknown as NextFunction;

    // Act: el controlador valida y delega el error al manejador global, como en server.ts.
    await controller.retrySingleReservationSync(req, res as unknown as Response, next);
    GlobalErrorHandler.handleError(forwarded, req, res as unknown as Response, vi.fn());

    // Assert
    expect(service.retryReservationSynchronization).not.toHaveBeenCalled();
    expect(forwarded).toBeInstanceOf(ZodError);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'El identificador de la cita (reservaId) debe ser un UUID válido.',
    });
  });
});
