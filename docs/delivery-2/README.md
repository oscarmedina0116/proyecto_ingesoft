# Entrega 2 · Sistema final y defensa

**Flujo que se defiende:** [REQ-03](../requirements/REQ-03.md) / [HU-003](../user-stories/HU-003.md), sincronización de citas con Google Calendar.
**Versión que se defiende:** tag `v1.0-delivery-2`.

## 1. Requisito, criterios y regla de negocio

| | |
| --- | --- |
| Requisito | [REQ-03 · Visualización de citas agendadas en Google Calendar](../requirements/REQ-03.md) |
| **Flujo principal** | **Escenario 2 · Cita nueva visible en Google Calendar.** Dado que tengo mi cuenta de Google conectada, cuando agendo una cita, entonces se crea un evento en mi Google Calendar con el espacio, la fecha y hora (America/Bogota), la ubicación y un recordatorio. |
| **Rechazo** | **Escenario 7 · Permisos denegados (excepción).** Dado que intento conectar mi cuenta, cuando rechazo la autorización en Google, entonces el sistema muestra "No se conectó tu Google Calendar porque no autorizaste el acceso. Tus citas siguen guardadas en UNAL-SPACE." y no guarda ninguna conexión. |
| **Regla de negocio** | **BR-03.1.** Solo se lleva a Google Calendar una cita vigente (`PENDIENTE` o `CONFIRMADA`, que no haya terminado) de un estudiante con conexión `CONECTADA`. |
| Cambio desde la Entrega 1 | REQ-03 decía "Business Rule: N/A". La regla ya estaba implementada y se registró el 9 de diciembre; ver [REQ-03 §8, Registro de cambios](../requirements/REQ-03.md#8-registro-de-cambios). |

## 2. Trazabilidad: criterio → código → prueba

| Criterio / regla | Código | Pruebas |
| --- | --- | --- |
| Escenario 2 (principal) | Trigger `fn_encolar_sync_calendario` en [`06_google_calendar_sync.sql`](../../database/06_google_calendar_sync.sql); `createSynchronizationReservation` en [`check-availability.service.ts`](../../backend/src/features/check-space-availability/check-availability.service.ts); envío a Google en [`google-calendar.service.ts`](../../backend/src/features/google-calendar-sync/google-calendar.service.ts) y [`google-calendar.gateway.ts`](../../backend/src/features/google-calendar-sync/google-calendar.gateway.ts) | Persistencia: [`google-calendar.persistence.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.persistence.test.ts) (prueba "Escenario 2") · Integración HTTP: [`google-calendar.integration.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.integration.test.ts) |
| Escenario 7 (rechazo) | `completeOAuthCallback` en [`google-calendar.service.ts`](../../backend/src/features/google-calendar-sync/google-calendar.service.ts); `handleGoogleOAuthCallback` en [`google-calendar.controller.ts`](../../backend/src/features/google-calendar-sync/google-calendar.controller.ts); mensaje en [`GoogleCalendarPanel.tsx`](../../frontend/src/features/google-calendar/GoogleCalendarPanel.tsx) | Servicio: [`google-calendar.business-rule.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.business-rule.test.ts) · Controlador: [`google-calendar.controller.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.controller.test.ts) · Persistencia (restricción): [`google-calendar.persistence.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.persistence.test.ts) |
| BR-03.1 | `isReservationSchedulable` en [`google-calendar.service.ts`](../../backend/src/features/google-calendar-sync/google-calendar.service.ts); `fn_encolar_sync_calendario` y `fn_resincronizar_citas` en [`06_google_calendar_sync.sql`](../../database/06_google_calendar_sync.sql) | Servicio: [`google-calendar.business-rule.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.business-rule.test.ts) y [`google-calendar.unit.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.unit.test.ts) · Persistencia: prueba "BR-03.1" en [`google-calendar.persistence.test.ts`](../../backend/src/features/google-calendar-sync/google-calendar.persistence.test.ts) |

Documentación de interfaz: [`docs/api/openapi.yaml`](../api/openapi.yaml).

## 3. Responsabilidades

| Responsabilidad | Integrante | Base (Jira) |
| --- | --- | --- |
| Interfaz (frontend) | Juan Sebastián Rodríguez León | SCRUM-12: botones de agendamiento |
| Lógica de negocio (servicio y controlador) | Oscar David Ariza Rojas | SCRUM-5, SCRUM-8, SCRUM-10: HU-003, cifrado, configuración de Google |
| Acceso a datos | David Fernando Ordóñez Pérez | SCRUM-11: base de datos y trigger de sincronización |
| Coordinación de la demo integrada | Oscar Andrés Andrade Medina | SCRUM-15: demo con cuentas de prueba; SCRUM-9: validación de respuestas |

> Propuesta armada desde Jira. Ajustarla si el equipo se repartió distinto: en la defensa, cada quien explica su parte.

## 4. Pruebas por responsabilidad (AAA)

| Responsabilidad | Prueba | Arrange | Act | Assert |
| --- | --- | --- | --- | --- |
| Persistencia | Escenario 2 | Base de prueba con el script maestro; Camila con conexión `CONECTADA` | Insertar una cita `CONFIRMADA` | Hay una fila en `sincronizaciones_calendario` con `accion = CREAR`, `estado = PENDIENTE`, `intentos = 0` y el `google_event_id` derivado del id de la cita |
| Persistencia | BR-03.1 | Santiago sin conexión | Insertar una cita `CONFIRMADA` | La cita existe y el outbox no cambió |
| Persistencia | Restricción | Santiago sin conexión | Insertar una conexión `CONECTADA` sin refresh token | PostgreSQL la rechaza con `ck_conexion_activa_completa` (código 23514) y no queda ninguna fila |
| Servicio | BR-03.1 principal | Cita `CONFIRMADA`, termina en una hora, no sincronizada | `isReservationSchedulable` | `true` |
| Servicio | BR-03.1 rechazo | Cita cancelada, o que ya terminó | `isReservationSchedulable` | `false` |
| Servicio | Escenario 7 | Stubs del repositorio y de Google | `completeOAuthCallback({ error: 'access_denied' })` | Estado `denied`, mensaje del criterio; no se canjea código ni se guarda conexión |
| Controlador | Éxito | Stub del servicio con la URL de consentimiento | `startGoogleOAuthFlow` | 200 y `{ success: true, data }` |
| Controlador | Rechazo | Stub del servicio con resultado `denied` | `handleGoogleOAuthCallback` con `error=access_denied` | 302 a `?googleCalendar=denied` |
| Controlador | Rechazo | `reservaId` que no es UUID | `retrySingleReservationSync` y manejador de errores | No llama al servicio; 400 `VALIDATION_ERROR` |
| Frontend | Demo integrada | Ver la sección 5 | | |

## 5. Demo integrada

Componentes reales: frontend, backend, PostgreSQL y Google Calendar con la cuenta de prueba `unalspace@gmail.com`. Pasos de preparación: [guion de la demo](../demo/SCRUM-15-demo-cuentas-de-prueba.md). Durante la demo, mostrar en las herramientas de desarrollo (pestaña Network) el método, la URL, el código y el cuerpo de cada petición.

**Escenario 2 (principal)**
1. Entrar como `carodriguezm@unal.edu.co` y conectar Google con `unalspace@gmail.com`.
2. Agendar una cita. Network: `POST /api/availability/reservations` → `201`, con `sincronizacion.estadoSincronizacion`.
3. Ver el evento en el calendario "UNAL-SPACE" de Google.
4. Verificar el estado guardado:
   ```sql
   SELECT r.id, r.estado, s.accion, s.estado AS sync, s.google_event_id
   FROM reservas r JOIN sincronizaciones_calendario s ON s.reserva_id = r.id
   ORDER BY r.creado_en DESC LIMIT 1;
   ```

**Escenario 7 (rechazo)**
1. Desconectar la cuenta, o entrar con un estudiante que nunca la conectó.
2. Pulsar "Conectar" y, en la pantalla de Google, pulsar **Cancelar**.
3. Network: `GET /api/google-calendar/oauth/callback?error=access_denied` → `302` a `?googleCalendar=denied`. En pantalla aparece el mensaje del criterio.
4. Verificar que el estado anterior se conservó:
   ```sql
   SELECT estado, refresh_token_cifrado IS NULL AS sin_token
   FROM conexiones_google c JOIN usuarios u ON u.id = c.usuario_id
   WHERE u.correo = 'sgomezp@unal.edu.co';
   ```
   (Sin filas, o en estado `DESCONECTADA` y sin token.)

## 6. Lo que está simulado o incompleto

- Las pruebas de servicio, controlador e integración HTTP usan dobles de Google. La única prueba con Google real es la demo.
- La autenticación del MVP no rechaza peticiones sin token: las atiende como el estudiante de demostración. Igual con `usuarioId` en el cuerpo de `POST /api/availability/reservations`. Se declara como limitación conocida.
- La app de Google está en modo prueba: solo las cuentas registradas como usuarios de prueba pueden conectarse.
