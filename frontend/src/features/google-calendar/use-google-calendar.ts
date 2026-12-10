import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiClient,
  GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
} from '../../shared/api/client';
import {
  BulkCalendarScheduleResult,
  GoogleConnectionStatusData,
  ReservationSyncDispatchFeedback,
  StudentReservationCalendarItem,
} from './google-calendar.types';

export const GOOGLE_CALENDAR_STATUS_QUERY_KEY = 'google-calendar-status';
export const GOOGLE_CALENDAR_RESERVATIONS_QUERY_KEY =
  'google-calendar-reservations';
export const GOOGLE_CALENDAR_API_BASE_PATH = '/google-calendar';

/**
 * Servicio HTTP del Vertical Slice `google-calendar` en el frontend (REQ-03 / HU-003).
 */
export class GoogleCalendarFrontendService {
  /**
   * Consulta el estado de conexión con Google Calendar del estudiante activo.
   *
   * @returns {Promise<GoogleConnectionStatusData>} Estado de conexión y divulgación de permisos.
   */
  public static async getConnectionStatus(): Promise<GoogleConnectionStatusData> {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: GoogleConnectionStatusData;
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/status`, {
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }

  /**
   * Solicita al backend la URL de autorización OAuth 2.0 protegida con PKCE y `state`.
   *
   * @returns {Promise<{ authorizationUrl: string; scopes: string[]; calendarName: string; descripcionPermisos: string }>} Datos de redirección OAuth.
   */
  public static async requestOAuthAuthorizationUrl(): Promise<{
    authorizationUrl: string;
    scopes: string[];
    calendarName: string;
    descripcionPermisos: string;
  }> {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: {
        authorizationUrl: string;
        scopes: string[];
        calendarName: string;
        descripcionPermisos: string;
      };
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/oauth/authorize`, {
      method: 'POST',
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }

  /**
   * Desconecta la cuenta de Google del estudiante revocando sus tokens y conservando sus citas en UNAL-SPACE.
   *
   * @returns {Promise<GoogleConnectionStatusData>} Nuevo estado `"No conectado"`.
   */
  public static async disconnectAccount(): Promise<GoogleConnectionStatusData> {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: GoogleConnectionStatusData;
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/disconnect`, {
      method: 'POST',
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }

  /**
   * Lista las citas agendadas por el estudiante junto con su estado de sincronización y enlaces `.ics` / Google Calendar.
   *
   * @returns {Promise<StudentReservationCalendarItem[]>} Lista de citas activas del estudiante.
   */
  public static async getStudentReservations(): Promise<
    StudentReservationCalendarItem[]
  > {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: StudentReservationCalendarItem[];
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/reservations`, {
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }

  /**
   * Reintenta manualmente la sincronización de una cita en estado `"No sincronizada con Google Calendar"` o `"Sincronización pendiente"`.
   *
   * @param {string} reservaId UUID de la cita a reintentar.
   * @returns {Promise<ReservationSyncDispatchFeedback>} Resultado del reintento.
   */
  public static async retryReservationSynchronization(
    reservaId: string
  ): Promise<ReservationSyncDispatchFeedback> {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: ReservationSyncDispatchFeedback;
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/reservations/${reservaId}/retry`, {
      method: 'POST',
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }

  /**
   * [T07 / SCRUM-12] Agenda en Google Calendar todas las citas activas y futuras que aún no están sincronizadas.
   *
   * @returns {Promise<BulkCalendarScheduleResult>} Conteo de citas agendadas y pendientes.
   */
  public static async scheduleAllReservations(): Promise<BulkCalendarScheduleResult> {
    let apiResponse = await ApiClient.requestJson<{
      success: boolean;
      data: BulkCalendarScheduleResult;
    }>(`${GOOGLE_CALENDAR_API_BASE_PATH}/reservations/schedule-all`, {
      method: 'POST',
      fallbackErrorMessage: GOOGLE_SYNC_CONNECTION_ERROR_MESSAGE,
    });
    return apiResponse.data;
  }
}

/**
 * Hook reactivo para obtener el estado actual de conexión con Google Calendar.
 *
 * @returns {ReturnType<typeof useQuery<GoogleConnectionStatusData>>} Estado reactivo de conexión OAuth.
 */
export function useGoogleCalendarStatus() {
  return useQuery<GoogleConnectionStatusData>({
    queryKey: [GOOGLE_CALENDAR_STATUS_QUERY_KEY],
    retry: false,
    queryFn: () => GoogleCalendarFrontendService.getConnectionStatus(),
  });
}

/**
 * Hook reactivo para listar las citas activas del estudiante con su estado de sincronización y respaldo `.ics`.
 *
 * @returns {ReturnType<typeof useQuery<StudentReservationCalendarItem[]>>} Lista reactiva de citas del estudiante.
 */
export function useGoogleCalendarReservations() {
  return useQuery<StudentReservationCalendarItem[]>({
    queryKey: [GOOGLE_CALENDAR_RESERVATIONS_QUERY_KEY],
    retry: false,
    queryFn: () => GoogleCalendarFrontendService.getStudentReservations(),
  });
}

/**
 * Hook de mutación para iniciar la conexión OAuth 2.0 con Google Calendar.
 *
 * @returns {ReturnType<typeof useMutation>} Mutación reactiva para obtener la URL de consentimiento OAuth.
 */
export function useAuthorizeGoogleCalendarMutation() {
  return useMutation({
    mutationFn: () =>
      GoogleCalendarFrontendService.requestOAuthAuthorizationUrl(),
  });
}

/**
 * Hook de mutación para desconectar la cuenta de Google Calendar y revocar permisos.
 *
 * @returns {ReturnType<typeof useMutation>} Mutación reactiva para desconectar cuenta.
 */
export function useDisconnectGoogleCalendarMutation() {
  let queryClientInstance = useQueryClient();

  return useMutation({
    mutationFn: () => GoogleCalendarFrontendService.disconnectAccount(),
    onSuccess: () => {
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_STATUS_QUERY_KEY],
      });
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_RESERVATIONS_QUERY_KEY],
      });
    },
  });
}

/**
 * Hook de mutación para reintentar manualmente la sincronización de una cita con Google Calendar.
 *
 * @returns {ReturnType<typeof useMutation>} Mutación reactiva para reintento manual.
 */
export function useRetryReservationSyncMutation() {
  let queryClientInstance = useQueryClient();

  return useMutation({
    mutationFn: (reservaId: string) =>
      GoogleCalendarFrontendService.retryReservationSynchronization(reservaId),
    onSuccess: () => {
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_STATUS_QUERY_KEY],
      });
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_RESERVATIONS_QUERY_KEY],
      });
    },
  });
}

/**
 * [T07 / SCRUM-12] Hook de mutación del botón "Agendar todas en Google Calendar".
 *
 * @returns {ReturnType<typeof useMutation>} Mutación reactiva para el agendamiento automático en lote.
 */
export function useScheduleAllReservationsMutation() {
  let queryClientInstance = useQueryClient();

  return useMutation({
    mutationFn: () => GoogleCalendarFrontendService.scheduleAllReservations(),
    onSuccess: () => {
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_STATUS_QUERY_KEY],
      });
      queryClientInstance.invalidateQueries({
        queryKey: [GOOGLE_CALENDAR_RESERVATIONS_QUERY_KEY],
      });
    },
  });
}
