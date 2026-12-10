import { describe, expect, it, vi } from 'vitest';
import { GoogleApiConfigService } from '../../shared/config/google-api-config';
import { GOOGLE_PERMISSION_DENIED_MESSAGE } from '../../shared/constants/app-constants';
import { TokenCipherService } from '../../shared/security/token-cipher';
import type { GoogleCalendarExternalGateway } from './google-calendar.gateway';
import type { GoogleCalendarQuery } from './google-calendar.query';
import { GoogleCalendarService } from './google-calendar.service';

/**
 * [Entrega 2 · Servicio] Regla de negocio BR-03.1 de REQ-03 y rechazo del Escenario 7.
 * Corre sin servidor y sin base de datos: el repositorio (GoogleCalendarQuery) y Google son dobles.
 */

const NOW = new Date('2026-12-10T15:00:00Z');
const IN_ONE_HOUR = new Date('2026-12-10T16:00:00Z');
const ONE_HOUR_AGO = new Date('2026-12-10T14:00:00Z');

describe('[Entrega 2] BR-03.1: solo se lleva a Google una cita vigente', () => {
  it('caso principal: una cita CONFIRMADA que aún no termina y no está en Google se puede agendar', () => {
    // Arrange
    let estado = 'CONFIRMADA';
    let syncState = 'PENDIENTE' as const;

    // Act
    let schedulable = GoogleCalendarService.isReservationSchedulable(estado, IN_ONE_HOUR, syncState, NOW);

    // Assert
    expect(schedulable).toBe(true);
  });

  it.each([
    ['cancelada', 'CANCELADA', IN_ONE_HOUR],
    ['que ya terminó', 'CONFIRMADA', ONE_HOUR_AGO],
  ])('rechazo: una cita %s no se agenda en Google', (_caso, estado, fechaFin) => {
    // Arrange: fechaFin y estado vienen de la tabla.
    // Act
    let schedulable = GoogleCalendarService.isReservationSchedulable(estado, fechaFin, 'PENDIENTE', NOW);

    // Assert
    expect(schedulable).toBe(false);
  });
});

describe('[Entrega 2] Escenario 7: el estudiante niega el permiso en Google', () => {
  it('no se canjea ningún código, no se guarda ninguna conexión y se devuelve el mensaje del criterio', async () => {
    // Arrange: stub del repositorio y de Google, para comprobar que no se tocan.
    let calendarQuery = {
      findConnectionByUserId: vi.fn(),
      upsertActiveConnection: vi.fn(),
    } as unknown as GoogleCalendarQuery;
    let calendarGateway = {
      exchangeAuthorizationCode: vi.fn(),
      ensureSecondaryCalendar: vi.fn(),
    } as unknown as GoogleCalendarExternalGateway;
    let service = new GoogleCalendarService({
      calendarQuery,
      calendarGateway,
      tokenCipher: new TokenCipherService(TokenCipherService.generateRandomKeyHex(), 1),
      configurationProvider: () =>
        GoogleApiConfigService.loadConfiguration({
          GOOGLE_CLIENT_ID: 'cliente-de-prueba.apps.googleusercontent.com',
          GOOGLE_CLIENT_SECRET: 'secreto-de-prueba',
          GOOGLE_REDIRECT_URI: 'http://localhost:3001/api/google-calendar/oauth/callback',
          FRONTEND_APP_URL: 'http://localhost:5173',
        }),
    });

    // Act
    let outcome = await service.completeOAuthCallback({ error: 'access_denied' });

    // Assert
    expect(outcome.status).toBe('denied');
    expect(outcome.redirectUrl).toBe('http://localhost:5173/?googleCalendar=denied');
    expect(outcome.message).toBe(GOOGLE_PERMISSION_DENIED_MESSAGE);
    expect(calendarGateway.exchangeAuthorizationCode).not.toHaveBeenCalled();
    expect(calendarQuery.upsertActiveConnection).not.toHaveBeenCalled();
  });
});
