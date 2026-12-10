import { DB_TIMEZONE } from '../../shared/constants/app-constants';

export const DETERMINISTIC_EVENT_ID_REGEX = /^[a-v0-9]{5,64}$/;
export const GOOGLE_TEMPLATE_BASE_URL =
  'https://calendar.google.com/calendar/render';
export const DEFAULT_ICS_REMINDER_MINUTES = 30;

export interface CalendarExportableAppointment {
  reservaId: string;
  espacioNombre: string;
  espacioCodigo?: string;
  ubicacionTexto: string;
  disciplinaNombre?: string;
  fechaInicio: Date | string;
  fechaFin: Date | string;
  reminderMinutes?: number;
  frontendBaseUrl?: string;
}

/**
 * Constructor determinístico de identificadores de eventos, fechas RFC 3339 en zona `America/Bogota`,
 * enlaces directos de plantilla a Google Calendar y archivos universales `.ics` (RFC 5545).
 * Cubre la Fase A y el Criterio de Aceptación CA #6 de HU-003 / REQ-03.
 */
export class GoogleCalendarLinksHelper {
  /**
   * Deriva el identificador determinista del evento en Google Calendar a partir del UUID de la reserva
   * eliminando los guiones. Como hexadecimal usa `[0-9a-f]`, cumple estrictamente `^[a-v0-9]{5,64}$`
   * exigido por Google Calendar API v3 y garantiza idempotencia ante reintentos (REQ-03 §7.4).
   *
   * @param {string} reservaId UUID de la cita/reserva en PostgreSQL.
   * @returns {string} Identificador determinístico de 32 caracteres para Google Calendar.
   */
  public static buildDeterministicGoogleEventId(reservaId: string): string {
    let normalizedId = String(reservaId || '')
      .trim()
      .toLowerCase()
      .replace(/-/g, '');

    if (!DETERMINISTIC_EVENT_ID_REGEX.test(normalizedId)) {
      throw new Error(
        `No fue posible derivar un google_event_id válido a partir de reservaId="${reservaId}".`
      );
    }

    return normalizedId;
  }

  /**
   * Formatea un instante `Date` o cadena ISO en representación RFC 3339 explícita para `America/Bogota` (`-05:00`),
   * garantizando consistencia horaria tanto en web como en dispositivos móviles (Prueba de zona horaria HU-003).
   *
   * @param {Date | string} instantInput Fecha/hora de inicio o fin de la cita.
   * @returns {string} Cadena RFC 3339 con offset `-05:00` (ej. `2026-12-09T10:00:00-05:00`).
   */
  public static formatRfc3339Bogota(instantInput: Date | string): string {
    let parsedDate =
      instantInput instanceof Date ? instantInput : new Date(instantInput);

    if (Number.isNaN(parsedDate.getTime())) {
      throw new Error('Fecha inválida al formatear timestamp para Google Calendar.');
    }

    let formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: DB_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    let partsMap: Record<string, string> = {};
    for (let part of formatter.formatToParts(parsedDate)) {
      partsMap[part.type] = part.value;
    }

    let normalizedHour = partsMap.hour === '24' ? '00' : partsMap.hour;
    return `${partsMap.year}-${partsMap.month}-${partsMap.day}T${normalizedHour}:${partsMap.minute}:${partsMap.second}-05:00`;
  }

  /**
   * Formatea un instante en marca compacta UTC (`YYYYMMDDTHHmmssZ`) requerida por enlaces TEMPLATE y RFC 5545.
   *
   * @param {Date | string} instantInput Fecha/hora a convertir a formato compacto UTC.
   * @returns {string} Marca temporal compacta UTC (ej. `20261209T150000Z`).
   */
  public static formatCompactUtcTimestamp(instantInput: Date | string): string {
    let parsedDate =
      instantInput instanceof Date ? instantInput : new Date(instantInput);

    if (Number.isNaN(parsedDate.getTime())) {
      throw new Error('Fecha inválida al convertir a timestamp compacto UTC.');
    }

    return parsedDate
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');
  }

  /**
   * Construye la descripción privada del evento minimizando datos personales (Prueba de privacidad HU-003):
   * incluye únicamente datos de la cita del estudiante y ningún dato personal de otros usuarios.
   *
   * @param {CalendarExportableAppointment} appointment Datos propios de la cita agendada.
   * @returns {string} Descripción legible para el evento de calendario.
   */
  public static buildPrivacySafeEventDescription(
    appointment: CalendarExportableAppointment
  ): string {
    let linesList: string[] = [
      `Reserva deportiva agendada en UNAL-SPACE (Universidad Nacional de Colombia - Sede Bogotá).`,
      `Espacio: ${appointment.espacioNombre}${appointment.espacioCodigo ? ` (${appointment.espacioCodigo})` : ''}`,
    ];

    if (appointment.disciplinaNombre) {
      linesList.push(`Disciplina: ${appointment.disciplinaNombre}`);
    }

    if (appointment.ubicacionTexto) {
      linesList.push(`Ubicación en campus: ${appointment.ubicacionTexto}`);
    }

    linesList.push(`ID de referencia UNAL-SPACE: ${appointment.reservaId}`);

    if (appointment.frontendBaseUrl) {
      linesList.push(`Portal UNAL-SPACE: ${appointment.frontendBaseUrl}`);
    }

    return linesList.join('\n');
  }

  /**
   * Genera la URL directa "Agregar a Google Calendar" (`action=TEMPLATE`) con todos los datos del evento
   * precargados y zona horaria `America/Bogota`, sin requerir OAuth ni permisos sobre la cuenta (CA #6).
   *
   * @param {CalendarExportableAppointment} appointment Datos de la cita agendada.
   * @returns {string} URL lista para abrir en una nueva pestaña hacia Google Calendar.
   */
  public static buildGoogleCalendarTemplateUrl(
    appointment: CalendarExportableAppointment
  ): string {
    let eventTitle = `Cita UNAL-SPACE: ${appointment.espacioNombre}`;
    let startUtcCompact = GoogleCalendarLinksHelper.formatCompactUtcTimestamp(
      appointment.fechaInicio
    );
    let endUtcCompact = GoogleCalendarLinksHelper.formatCompactUtcTimestamp(
      appointment.fechaFin
    );
    let descriptionText =
      GoogleCalendarLinksHelper.buildPrivacySafeEventDescription(appointment);

    let urlSearchParams = new URLSearchParams({
      action: 'TEMPLATE',
      text: eventTitle,
      dates: `${startUtcCompact}/${endUtcCompact}`,
      ctz: DB_TIMEZONE,
      location: appointment.ubicacionTexto || 'Campus UNAL Sede Bogotá',
      details: descriptionText,
    });

    return `${GOOGLE_TEMPLATE_BASE_URL}?${urlSearchParams.toString()}`;
  }

  /**
   * Escapa caracteres especiales de texto conforme a la sección 3.3.11 del estándar iCalendar (RFC 5545).
   *
   * @param {string} rawText Texto sin escapar.
   * @returns {string} Texto escapado compatible con propiedades `.ics`.
   */
  private static escapeIcsText(rawText: string): string {
    return String(rawText || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n');
  }

  /**
   * Genera el contenido completo de un archivo de calendario universal `.ics` (estándar RFC 5545)
   * con recordatorio previo (`VALARM`), para estudiantes que no deseen conectar su cuenta de Google (CA #6).
   *
   * @param {CalendarExportableAppointment} appointment Datos de la cita agendada.
   * @param {Date} [generatedAtDate] Instante opcional de generación para `DTSTAMP`.
   * @returns {string} Contenido iCalendar separado por CRLF (`\r\n`).
   */
  public static buildIcsCalendarFileContent(
    appointment: CalendarExportableAppointment,
    generatedAtDate: Date = new Date()
  ): string {
    let deterministicUid = `${GoogleCalendarLinksHelper.buildDeterministicGoogleEventId(
      appointment.reservaId
    )}@unalspace.unal.edu.co`;
    let dtStampUtc =
      GoogleCalendarLinksHelper.formatCompactUtcTimestamp(generatedAtDate);
    let dtStartUtc = GoogleCalendarLinksHelper.formatCompactUtcTimestamp(
      appointment.fechaInicio
    );
    let dtEndUtc = GoogleCalendarLinksHelper.formatCompactUtcTimestamp(
      appointment.fechaFin
    );
    let eventSummary = GoogleCalendarLinksHelper.escapeIcsText(
      `Cita UNAL-SPACE: ${appointment.espacioNombre}`
    );
    let eventLocation = GoogleCalendarLinksHelper.escapeIcsText(
      appointment.ubicacionTexto || 'Campus UNAL Sede Bogotá'
    );
    let eventDescription = GoogleCalendarLinksHelper.escapeIcsText(
      GoogleCalendarLinksHelper.buildPrivacySafeEventDescription(appointment)
    );
    let reminderMinutes =
      appointment.reminderMinutes ?? DEFAULT_ICS_REMINDER_MINUTES;

    let icsLines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//UNALSpace//Universidad Nacional de Colombia Sede Bogota//ES',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:UNAL-SPACE',
      `X-WR-TIMEZONE:${DB_TIMEZONE}`,
      'BEGIN:VEVENT',
      `UID:${deterministicUid}`,
      `DTSTAMP:${dtStampUtc}`,
      `DTSTART:${dtStartUtc}`,
      `DTEND:${dtEndUtc}`,
      `SUMMARY:${eventSummary}`,
      `LOCATION:${eventLocation}`,
      `DESCRIPTION:${eventDescription}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      `TRIGGER:-PT${reminderMinutes}M`,
      'ACTION:DISPLAY',
      `DESCRIPTION:Recordatorio de cita en UNAL-SPACE (${eventSummary})`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ];

    return icsLines.join('\r\n');
  }
}
