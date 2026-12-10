import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarCheck2,
  CalendarPlus,
  CalendarSync,
  Clock,
  Download,
  ExternalLink,
  Info,
  Link2,
  Link2Off,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  GOOGLE_PERMISSION_DENIED_MESSAGE,
  GOOGLE_RECONNECT_REQUIRED_MESSAGE,
} from '../../shared/api/client';
import { useToast } from '../../shared/components/Toast';
import {
  useCancelReservationMutation,
  useRescheduleReservationMutation,
} from '../space-availability/use-space-availability';
import { StudentReservationCalendarItem } from './google-calendar.types';
import {
  useAuthorizeGoogleCalendarMutation,
  useDisconnectGoogleCalendarMutation,
  useGoogleCalendarReservations,
  useGoogleCalendarStatus,
  useRetryReservationSyncMutation,
  useScheduleAllReservationsMutation,
} from './use-google-calendar';

export const RESCHEDULE_HOUR_OPTIONS: readonly string[] = [
  '06:00',
  '07:00',
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  '20:00',
];

/**
 * Renderiza el panel del Vertical Slice `google-calendar` (REQ-03 / HU-003 / SCRUM-5).
 * Permite:
 * - CA #1: Ver permisos solicitados, conectar cuenta OAuth 2.0 + PKCE y visualizar estado "Conectado" con correo y calendario "UNAL-SPACE".
 * - CA #2, #3, #4: Visualizar citas sincronizadas, reprogramarlas sin duplicar eventos y cancelarlas.
 * - CA #5: Desconectar la cuenta revocando acceso ("No conectado") y conservando citas en UNAL-SPACE.
 * - CA #6: Usar la alternativa sin permisos "Agregar a mi calendario" (enlace precargado a Google Calendar o descarga `.ics`).
 * - Manejo de Errores #1 a #6: Mensajes exactos de permisos denegados, reconexión requerida, reintentos y "No sincronizada con Google Calendar".
 *
 * @returns {React.JSX.Element} Panel interactivo de integración con Google Calendar.
 */
export function renderGoogleCalendarPanel(): React.JSX.Element {
  let { showToast } = useToast();
  let { data: connectionStatus, refetch: refetchStatus } =
    useGoogleCalendarStatus();
  let { data: studentReservations = [], refetch: refetchReservations } =
    useGoogleCalendarReservations();

  let authorizeMutation = useAuthorizeGoogleCalendarMutation();
  let disconnectMutation = useDisconnectGoogleCalendarMutation();
  let retrySyncMutation = useRetryReservationSyncMutation();
  let scheduleAllMutation = useScheduleAllReservationsMutation();
  let rescheduleMutation = useRescheduleReservationMutation();
  let cancelMutation = useCancelReservationMutation();

  let [permissionDeniedAlert, setPermissionDeniedAlert] = useState<
    string | null
  >(null);
  let [showPermissionsDisclosure, setShowPermissionsDisclosure] =
    useState<boolean>(false);
  let [editingReservationId, setEditingReservationId] = useState<string | null>(
    null
  );
  let [rescheduleDate, setRescheduleDate] = useState<string>('');
  let [rescheduleHour, setRescheduleHour] = useState<string>('10:00');

  // Detecta el retorno del callback OAuth 2.0 (?googleCalendar=connected | denied | error)
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    let currentUrl = new URL(window.location.href);
    let callbackResult = currentUrl.searchParams.get('googleCalendar');
    if (!callbackResult) {
      return;
    }

    if (callbackResult === 'denied') {
      setPermissionDeniedAlert(GOOGLE_PERMISSION_DENIED_MESSAGE);
      showToast(GOOGLE_PERMISSION_DENIED_MESSAGE, 'error');
    } else if (callbackResult === 'connected') {
      setPermissionDeniedAlert(null);
      showToast(
        'Cuenta de Google Calendar conectada. Se vinculó el calendario secundario "UNAL-SPACE".',
        'success'
      );
      refetchStatus();
      refetchReservations();
    } else if (callbackResult === 'error') {
      showToast(
        'No fue posible completar la conexión con Google Calendar. Inténtalo nuevamente o usa "Agregar a mi calendario".',
        'error'
      );
    }

    currentUrl.searchParams.delete('googleCalendar');
    window.history.replaceState({}, document.title, currentUrl.toString());
  }, [refetchReservations, refetchStatus, showToast]);

  /**
   * Inicia el flujo incremental OAuth 2.0 + PKCE redirigiendo al estudiante a la pantalla de Google.
   *
   * @returns {Promise<void>}
   */
  let handleConnectGoogleCalendar = async (): Promise<void> => {
    try {
      setPermissionDeniedAlert(null);
      let oauthAuthorizationData = await authorizeMutation.mutateAsync();
      window.location.assign(oauthAuthorizationData.authorizationUrl);
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo iniciar la autorización con Google Calendar.';
      showToast(message, 'error');
    }
  };

  /**
   * Desconecta la cuenta de Google revocando tokens y conservando las citas dentro de UNAL-SPACE (CA #5).
   *
   * @returns {Promise<void>}
   */
  let handleDisconnectGoogleCalendar = async (): Promise<void> => {
    try {
      await disconnectMutation.mutateAsync();
      showToast(
        'Cuenta de Google desconectada ("No conectado"). Tus citas siguen guardadas en UNAL-SPACE sin alteraciones.',
        'info'
      );
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo desconectar la cuenta de Google.';
      showToast(message, 'error');
    }
  };

  /**
   * Reintenta sincronizar manualmente una cita pendiente o con error (HU-003 Error #6).
   *
   * @param {string} reservaId UUID de la cita a reintentar.
   * @returns {Promise<void>}
   */
  let handleManualRetrySync = async (reservaId: string): Promise<void> => {
    try {
      let feedback = await retrySyncMutation.mutateAsync(reservaId);
      if (feedback.advertenciaToast) {
        showToast(feedback.advertenciaToast, 'error');
      } else {
        showToast(
          `Estado de sincronización actualizado: "${feedback.textoUi}".`,
          'success'
        );
      }
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo reintentar la sincronización.';
      showToast(message, 'error');
    }
  };

  /**
   * [T07 / SCRUM-12] Envía de inmediato una cita aún no sincronizada a Google Calendar
   * (botón "Agendar en Google Calendar").
   *
   * @param {string} reservaId UUID de la cita a agendar.
   * @returns {Promise<void>}
   */
  let handleScheduleSingleReservation = async (
    reservaId: string
  ): Promise<void> => {
    try {
      let feedback = await retrySyncMutation.mutateAsync(reservaId);
      if (feedback.advertenciaToast) {
        showToast(feedback.advertenciaToast, 'error');
      } else if (feedback.estadoSincronizacion === 'SINCRONIZADA') {
        showToast('Tu cita quedó agendada en Google Calendar.', 'success');
      } else {
        showToast(
          `Estado de sincronización actualizado: "${feedback.textoUi}".`,
          'info'
        );
      }
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo agendar la cita en Google Calendar.';
      showToast(message, 'error');
    }
  };

  /**
   * [T07 / SCRUM-12] Agenda en Google Calendar todas las citas pendientes del estudiante
   * (botón "Agendar todas en Google Calendar").
   *
   * @returns {Promise<void>}
   */
  let handleScheduleAllReservations = async (): Promise<void> => {
    try {
      let bulkResult = await scheduleAllMutation.mutateAsync();
      showToast(
        bulkResult.mensaje,
        bulkResult.requiereReconexion
          ? 'error'
          : bulkResult.totalPendientes > 0
            ? 'info'
            : 'success'
      );
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudieron agendar tus citas en Google Calendar.';
      showToast(message, 'error');
    }
  };

  /**
   * Abre el formulario en línea para reprogramar una cita existente (HU-003 CA #3).
   *
   * @param {StudentReservationCalendarItem} reservationItem Cita seleccionada para reprogramar.
   * @returns {void}
   */
  let openInlineRescheduleForm = (
    reservationItem: StudentReservationCalendarItem
  ): void => {
    setEditingReservationId(reservationItem.reservaId);
    setRescheduleDate(reservationItem.fechaLocal);
    setRescheduleHour(reservationItem.horaInicioLocal.slice(0, 5));
  };

  /**
   * Ejecuta la reprogramación de la cita y actualiza el mismo evento en Google Calendar sin duplicarlo (CA #3).
   *
   * @param {string} reservaId UUID de la cita a reprogramar.
   * @returns {Promise<void>}
   */
  let submitReservationReschedule = async (
    reservaId: string
  ): Promise<void> => {
    try {
      let response = await rescheduleMutation.mutateAsync({
        reservaId,
        fecha: rescheduleDate,
        horaInicio: rescheduleHour,
        duracionMinutos: 60,
      });
      setEditingReservationId(null);
      showToast(response.mensaje, 'success');
      if (response.sincronizacion?.advertenciaToast) {
        showToast(response.sincronizacion.advertenciaToast, 'error');
      }
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo reprogramar la cita.';
      showToast(message, 'error');
    }
  };

  /**
   * Cancela una cita activa eliminando también su evento correspondiente en Google Calendar (CA #4).
   *
   * @param {string} reservaId UUID de la cita a cancelar.
   * @returns {Promise<void>}
   */
  let handleCancelStudentReservation = async (
    reservaId: string
  ): Promise<void> => {
    try {
      let response = await cancelMutation.mutateAsync(reservaId);
      showToast(response.mensaje, 'success');
      if (response.sincronizacion?.advertenciaToast) {
        showToast(response.sincronizacion.advertenciaToast, 'error');
      }
    } catch (caughtError) {
      let message =
        caughtError instanceof Error
          ? caughtError.message
          : 'No se pudo cancelar la cita.';
      showToast(message, 'error');
    }
  };

  let currentConnectionCode = connectionStatus?.estadoCodigo || 'DESCONECTADA';
  let currentConnectionLabel = connectionStatus?.estadoTexto || 'No conectado';
  let isGoogleConnected = currentConnectionCode === 'CONECTADA';
  let schedulableReservationsCount = studentReservations.filter(
    (reservationItem) => reservationItem.puedeAgendarEnGoogle
  ).length;

  return (
    <section
      aria-label="Integración y sincronización de citas con Google Calendar"
      className="mb-8 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
    >
      {/* Cabecera de estado de conexión OAuth 2.0 (CA #1, CA #5, Error #2) */}
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-unal-green ring-1 ring-emerald-600/20">
            <CalendarCheck2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-extrabold text-slate-900 sm:text-lg">
                Sincronización con Google Calendar
              </h2>

              <span
                data-testid="google-connection-status-badge"
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-xs font-bold ring-1 ${
                  currentConnectionCode === 'CONECTADA'
                    ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/30'
                    : currentConnectionCode === 'RECONEXION_REQUERIDA'
                      ? 'bg-amber-50 text-amber-900 ring-amber-500/40'
                      : 'bg-slate-100 text-slate-700 ring-slate-300'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    currentConnectionCode === 'CONECTADA'
                      ? 'bg-emerald-600'
                      : currentConnectionCode === 'RECONEXION_REQUERIDA'
                        ? 'bg-amber-600'
                        : 'bg-slate-400'
                  }`}
                />
                <span>{currentConnectionLabel}</span>
              </span>
            </div>

            {currentConnectionCode === 'CONECTADA' ? (
              <p className="mt-1 text-xs text-slate-600">
                Cuenta vinculada:{' '}
                <strong className="text-slate-900">
                  {connectionStatus?.googleEmail || 'Cuenta Google autorizada'}
                </strong>{' '}
                · Calendario secundario activo:{' '}
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-bold text-emerald-800">
                  {connectionStatus?.calendarioNombre || 'UNAL-SPACE'}
                </span>{' '}
                (America/Bogota)
              </p>
            ) : (
              <p className="mt-1 text-xs text-slate-600">
                Sincroniza automáticamente tus reservas deportivas en un calendario secundario{' '}
                <strong>"UNAL-SPACE"</strong> o usa{' '}
                <strong>"Agregar a mi calendario"</strong> (.ics / enlace directo) sin conectar tu cuenta.
              </p>
            )}
          </div>
        </div>

        {/* Botones de acción OAuth y divulgación de permisos mínimos (CA #1 y CA #5) */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              setShowPermissionsDisclosure(!showPermissionsDisclosure)
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
          >
            <ShieldCheck
              className="h-3.5 w-3.5 text-unal-green"
              aria-hidden="true"
            />
            <span>
              {showPermissionsDisclosure
                ? 'Ocultar permisos'
                : 'Ver permisos solicitados'}
            </span>
          </button>

          {currentConnectionCode === 'CONECTADA' ? (
            <button
              type="button"
              disabled={disconnectMutation.isPending}
              onClick={handleDisconnectGoogleCalendar}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-800 transition hover:bg-red-100 disabled:opacity-50"
            >
              <Link2Off className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Desconectar cuenta</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={authorizeMutation.isPending}
              onClick={handleConnectGoogleCalendar}
              className="inline-flex items-center gap-1.5 rounded-xl bg-unal-green px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-unal-dark disabled:opacity-50"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {currentConnectionCode === 'RECONEXION_REQUERIDA'
                  ? 'Reconectar Google Calendar'
                  : 'Conectar Google Calendar'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Divulgación transparente del scope mínimo OAuth (HU-003 CA #1 / Prueba de permisos) */}
      {showPermissionsDisclosure && (
        <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 text-xs text-slate-800">
          <p className="flex items-center gap-1.5 font-bold text-emerald-950">
            <Info className="h-4 w-4 text-unal-green" aria-hidden="true" />
            <span>Permisos mínimos solicitados por UNAL-SPACE (OAuth 2.0 + PKCE):</span>
          </p>
          <p className="mt-1 leading-relaxed">
            {connectionStatus?.descripcionPermisos ||
              'UNAL-SPACE solicita únicamente permiso para crear y administrar el calendario secundario "UNAL-SPACE" (calendar.app.created) y mostrar el correo de tu cuenta vinculada, sin leer ni alterar tus calendarios personales.'}
          </p>
          {connectionStatus && !connectionStatus.oauthConfiguradoEnServidor && (
            <p className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 font-medium text-amber-950">
              Nota de entorno local: Para abrir la pantalla de consentimiento real de Google Cloud, configura{' '}
              <code>GOOGLE_CLIENT_ID</code> y <code>GOOGLE_CLIENT_SECRET</code> en{' '}
              <code>backend/.env</code>. Mientras tanto, puedes usar libremente{' '}
              <strong>"Agregar a mi calendario"</strong> (enlace precargado o archivo <code>.ics</code>) en cualquiera de tus citas.
            </p>
          )}
        </div>
      )}

      {/* Alerta Error #1: Permisos denegados en pantalla de Google */}
      {permissionDeniedAlert && (
        <div
          role="alert"
          data-testid="google-permission-denied-alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
              aria-hidden="true"
            />
            <p className="font-bold">{permissionDeniedAlert}</p>
          </div>
          <button
            type="button"
            onClick={handleConnectGoogleCalendar}
            className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-amber-950"
          >
            Reintentar conexión
          </button>
        </div>
      )}

      {/* Alerta Error #2: Acceso expirado o revocado ("Reconexión requerida") */}
      {currentConnectionCode === 'RECONEXION_REQUERIDA' && (
        <div
          role="alert"
          data-testid="google-reconnect-required-alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-xs text-red-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-red-700"
              aria-hidden="true"
            />
            <p className="font-bold">
              {connectionStatus?.mensajeEstado ||
                GOOGLE_RECONNECT_REQUIRED_MESSAGE}
            </p>
          </div>
          <button
            type="button"
            onClick={handleConnectGoogleCalendar}
            className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-800"
          >
            Volver a conectar cuenta
          </button>
        </div>
      )}

      {/* Listado de citas agendadas del estudiante activo con estados de sincronización, reprogramación y respaldo CA #6 */}
      <div className="mt-5 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-600">
            <Calendar className="h-4 w-4 text-unal-green" aria-hidden="true" />
            <span>
              Mis Citas Agendadas en UNAL-SPACE ({studentReservations.length})
            </span>
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {/* [T07 / SCRUM-12] Agendamiento automático en lote */}
            {isGoogleConnected && schedulableReservationsCount > 0 && (
              <button
                type="button"
                data-testid="google-schedule-all-button"
                disabled={scheduleAllMutation.isPending}
                onClick={handleScheduleAllReservations}
                className="inline-flex items-center gap-1 rounded-lg bg-unal-green px-2.5 py-1 text-xs font-bold text-white shadow-sm transition hover:bg-unal-dark disabled:opacity-50"
              >
                <CalendarSync className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {scheduleAllMutation.isPending
                    ? 'Agendando...'
                    : `Agendar todas en Google Calendar (${schedulableReservationsCount})`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                refetchStatus();
                refetchReservations();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>Actualizar estado</span>
            </button>
          </div>
        </div>

        {studentReservations.length === 0 ? (
          <p className="mt-2 rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-600">
            Aún no tienes citas activas agendadas con este perfil estudiantil. Abre cualquier escenario deportivo en el catálogo y pulsa{' '}
            <strong>"Reservar"</strong> en una franja disponible para agendar y sincronizar tu cita.
          </p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {studentReservations.map((reservationItem) => {
              let isEditingThisReservation =
                editingReservationId === reservationItem.reservaId;

              let syncBadgeStyles =
                reservationItem.estadoSincronizacion === 'SINCRONIZADA'
                  ? 'bg-emerald-50 text-emerald-800 ring-emerald-600/30'
                  : reservationItem.estadoSincronizacion === 'PENDIENTE'
                    ? 'bg-amber-50 text-amber-900 ring-amber-500/30'
                    : reservationItem.estadoSincronizacion === 'ERROR' ||
                        reservationItem.estadoSincronizacion ===
                          'RECONEXION_REQUERIDA'
                      ? 'bg-red-50 text-red-800 ring-red-500/30'
                      : 'bg-slate-100 text-slate-700 ring-slate-300';

              return (
                <li
                  key={reservationItem.reservaId}
                  className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs transition hover:border-slate-300"
                >
                  <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                          {reservationItem.espacioCodigo}
                        </span>
                        <span className="text-sm font-extrabold text-slate-900">
                          {reservationItem.espacioNombre}
                        </span>
                        <span className="rounded-md bg-emerald-100/80 px-2 py-0.5 font-semibold text-emerald-900">
                          {reservationItem.disciplinaNombre}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1 ${syncBadgeStyles}`}
                        >
                          {reservationItem.textoSincronizacionUi}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-slate-600">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                          <Clock
                            className="h-3.5 w-3.5 text-unal-green"
                            aria-hidden="true"
                          />
                          {reservationItem.fechaLocal} ·{' '}
                          {reservationItem.horaInicioLocal} –{' '}
                          {reservationItem.horaFinLocal} (America/Bogota)
                        </span>
                        {reservationItem.ubicacionEvento && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin
                              className="h-3.5 w-3.5 text-slate-400"
                              aria-hidden="true"
                            />
                            {reservationItem.ubicacionEvento}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Acciones por cita: Reintentar (Error #6), Agregar a mi calendario (CA #6), Reprogramar (CA #3) y Cancelar (CA #4) */}
                    <div className="flex flex-wrap items-center gap-2">
                      {/* [T07 / SCRUM-12] Agendamiento automático de una cita aún no sincronizada */}
                      {isGoogleConnected &&
                        reservationItem.puedeAgendarEnGoogle &&
                        !reservationItem.puedeReintentar && (
                          <button
                            type="button"
                            data-testid="google-schedule-reservation-button"
                            disabled={retrySyncMutation.isPending}
                            onClick={() =>
                              handleScheduleSingleReservation(
                                reservationItem.reservaId
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-unal-green px-2.5 py-1.5 font-bold text-white transition hover:bg-unal-dark disabled:opacity-50"
                          >
                            <CalendarSync className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Agendar en Google Calendar</span>
                          </button>
                        )}

                      {reservationItem.puedeReintentar &&
                        isGoogleConnected && (
                          <button
                            type="button"
                            disabled={retrySyncMutation.isPending}
                            onClick={() =>
                              handleManualRetrySync(reservationItem.reservaId)
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 font-bold text-white transition hover:bg-amber-700 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            <span>Reintentar</span>
                          </button>
                        )}

                      {/* CA #6: Alternativa sin conectar la cuenta ("Agregar a mi calendario": Google Template + .ics) */}
                      <a
                        href={reservationItem.googleCalendarTemplateUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Abrir en Google Calendar con los datos del evento precargados sin requerir permisos OAuth"
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 font-bold text-emerald-900 transition hover:bg-emerald-50"
                      >
                        <CalendarPlus
                          className="h-3.5 w-3.5 text-unal-green"
                          aria-hidden="true"
                        />
                        <span>Agregar a mi calendario</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>

                      <a
                        href={reservationItem.icsDownloadUrl}
                        download
                        title="Descargar archivo de calendario universal (.ics) sin conectar cuenta"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 transition hover:bg-slate-100"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>.ics</span>
                      </a>

                      <button
                        type="button"
                        onClick={() =>
                          isEditingThisReservation
                            ? setEditingReservationId(null)
                            : openInlineRescheduleForm(reservationItem)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-800 transition hover:bg-slate-100"
                      >
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {isEditingThisReservation
                            ? 'Cerrar'
                            : 'Reprogramar'}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={cancelMutation.isPending}
                        onClick={() =>
                          handleCancelStudentReservation(
                            reservationItem.reservaId
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 font-semibold text-white transition hover:bg-red-700 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancelar</span>
                      </button>
                    </div>
                  </div>

                  {/* Formulario en línea para Reprogramar Cita (HU-003 CA #3) */}
                  {isEditingThisReservation && (
                    <form
                      onSubmit={(formEvent) => {
                        formEvent.preventDefault();
                        submitReservationReschedule(reservationItem.reservaId);
                      }}
                      className="mt-3 flex flex-wrap items-end gap-3 rounded-xl border border-emerald-200 bg-white p-3"
                    >
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700">
                          Nueva fecha (Lunes a Viernes)
                        </label>
                        <input
                          type="date"
                          required
                          value={rescheduleDate}
                          onChange={(changeEvent) =>
                            setRescheduleDate(changeEvent.target.value)
                          }
                          className="mt-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-unal-green focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700">
                          Nueva hora de inicio
                        </label>
                        <select
                          value={rescheduleHour}
                          onChange={(changeEvent) =>
                            setRescheduleHour(changeEvent.target.value)
                          }
                          className="mt-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-unal-green focus:outline-none"
                        >
                          {RESCHEDULE_HOUR_OPTIONS.map((hourOption) => (
                            <option key={hourOption} value={hourOption}>
                              {hourOption} (1 hora)
                            </option>
                          ))}
                        </select>
                      </div>

                      <button
                        type="submit"
                        disabled={rescheduleMutation.isPending}
                        className="rounded-lg bg-unal-green px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-unal-dark disabled:opacity-50"
                      >
                        Confirmar reprogramación
                      </button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

export const GoogleCalendarPanel = renderGoogleCalendarPanel;
