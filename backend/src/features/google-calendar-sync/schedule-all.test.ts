import { describe, expect, it, vi } from 'vitest';
import { GOOGLE_RECONNECT_REQUIRED_MESSAGE } from '../../shared/constants/app-constants';
import { GoogleApiConfigService } from '../../shared/config/google-api-config';
import { TokenCipherService } from '../../shared/security/token-cipher';
import { GoogleCalendarExternalGateway } from './google-calendar.gateway';
import {
  GoogleCalendarQuery,
  StoredGoogleConnectionRow,
} from './google-calendar.query';
import { GoogleCalendarService } from './google-calendar.service';

describe('[T07 / SCRUM-12] Botón "Agendar en Google Calendar" — agendamiento automático de citas', () => {
  const TEST_USER_ID = 'c0000000-0000-4ccc-cccc-000000000001';

  function buildConnection(
    estado: StoredGoogleConnectionRow['estado']
  ): StoredGoogleConnectionRow {
    return {
      id: 'e0000000-0000-4eee-eeee-000000000001',
      usuarioId: TEST_USER_ID,
      googleEmail: 'carodriguezm@unal.edu.co',
      calendarioId: 'unal-space-secondary-cal-id@group.calendar.google.com',
      refreshTokenCifrado: Buffer.from('cifrado'),
      claveVersion: 1,
      scopesOtorgados: [],
      estado,
      conectadoEn: new Date(),
      desconectadoEn: null,
      ultimoError: null,
    };
  }

  function createService(options: {
    connection: StoredGoogleConnectionRow | null;
    pendingReservationIds: string[];
  }) {
    let mockQuery = {
      findConnectionByUserId: vi.fn(async () => options.connection),
      enqueueFutureReservationsOnConnect: vi.fn(
        async () => options.pendingReservationIds.length
      ),
      findStudentReservationsWithSyncStatus: vi.fn(async () => [
        ...options.pendingReservationIds.map((reservaId) => ({
          reservaId,
          estadoSincronizacion: 'PENDIENTE',
        })),
        { reservaId: 'ya-sincronizada', estadoSincronizacion: 'SINCRONIZADA' },
      ]),
    };

    let service = new GoogleCalendarService({
      calendarQuery: mockQuery as unknown as GoogleCalendarQuery,
      calendarGateway: {} as GoogleCalendarExternalGateway,
      tokenCipher: new TokenCipherService(
        TokenCipherService.generateRandomKeyHex(),
        1
      ),
      configurationProvider: () => GoogleApiConfigService.loadConfiguration({}),
    });

    return { service, mockQuery };
  }

  it('rechaza "Agendar todas" si la cuenta de Google no está conectada', async () => {
    let { service, mockQuery } = createService({
      connection: buildConnection('DESCONECTADA'),
      pendingReservationIds: ['r1'],
    });

    await expect(
      service.scheduleAllReservationsInGoogleCalendar(TEST_USER_ID)
    ).rejects.toThrow(/Conecta tu cuenta de Google Calendar/);
    expect(mockQuery.enqueueFutureReservationsOnConnect).not.toHaveBeenCalled();
  });

  it('encola y despacha solo las citas pendientes, contando sincronizadas y pendientes', async () => {
    let { service, mockQuery } = createService({
      connection: buildConnection('CONECTADA'),
      pendingReservationIds: ['r1', 'r2', 'r3'],
    });
    let dispatchSpy = vi
      .spyOn(service, 'dispatchReservationSyncBestEffort')
      .mockImplementation(async (reservaId: string) => ({
        sincronizacionEncolada: true,
        estadoSincronizacion: reservaId === 'r3' ? 'PENDIENTE' : 'SINCRONIZADA',
        textoUi: '',
        googleEventId: null,
        duracionMs: null,
        advertenciaToast: null,
      }));

    let result =
      await service.scheduleAllReservationsInGoogleCalendar(TEST_USER_ID);

    expect(mockQuery.enqueueFutureReservationsOnConnect).toHaveBeenCalledWith(
      TEST_USER_ID
    );
    expect(dispatchSpy).toHaveBeenCalledTimes(3);
    expect(dispatchSpy).not.toHaveBeenCalledWith('ya-sincronizada');
    expect(result.totalSincronizadas).toBe(2);
    expect(result.totalPendientes).toBe(1);
    expect(result.mensaje).toMatch(/reintentarán automáticamente/);
  });

  it('informa que no hay nada por agendar cuando todas ya están en Google Calendar', async () => {
    let { service } = createService({
      connection: buildConnection('CONECTADA'),
      pendingReservationIds: [],
    });

    let result =
      await service.scheduleAllReservationsInGoogleCalendar(TEST_USER_ID);

    expect(result.totalSincronizadas).toBe(0);
    expect(result.mensaje).toBe('Todas tus citas ya están en Google Calendar.');
  });

  it('pide reconectar la cuenta si Google rechaza el acceso durante el agendamiento', async () => {
    let { service } = createService({
      connection: buildConnection('CONECTADA'),
      pendingReservationIds: ['r1'],
    });
    vi.spyOn(service, 'dispatchReservationSyncBestEffort').mockResolvedValue({
      sincronizacionEncolada: true,
      estadoSincronizacion: 'RECONEXION_REQUERIDA',
      textoUi: '',
      googleEventId: null,
      duracionMs: null,
      advertenciaToast: null,
    });

    let result =
      await service.scheduleAllReservationsInGoogleCalendar(TEST_USER_ID);

    expect(result.requiereReconexion).toBe(true);
    expect(result.mensaje).toBe(GOOGLE_RECONNECT_REQUIRED_MESSAGE);
  });

  it('habilita "Agendar en Google Calendar" solo para citas activas, futuras y no sincronizadas', () => {
    let now = new Date('2026-12-08T12:00:00-05:00');
    let future = new Date('2026-12-09T12:00:00-05:00');
    let past = new Date('2026-12-07T12:00:00-05:00');

    expect(
      GoogleCalendarService.isReservationSchedulable('CONFIRMADA', future, 'SIN_CONEXION', now)
    ).toBe(true);
    expect(
      GoogleCalendarService.isReservationSchedulable('PENDIENTE', future, 'OMITIDA', now)
    ).toBe(true);
    expect(
      GoogleCalendarService.isReservationSchedulable('CONFIRMADA', future, 'SINCRONIZADA', now)
    ).toBe(false);
    expect(
      GoogleCalendarService.isReservationSchedulable('CANCELADA', future, 'SIN_CONEXION', now)
    ).toBe(false);
    expect(
      GoogleCalendarService.isReservationSchedulable('CONFIRMADA', past, 'SIN_CONEXION', now)
    ).toBe(false);
  });
});
