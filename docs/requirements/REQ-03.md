# [REQ-03] — Visualización de citas agendadas en Google Calendar

| | |
|---|---|
| **Status** | Draft |
| **Team / Author(s)** | Oscar Andres Andrade Medina, Oscar David Ariza Rojas, David Fernando Ordoñez Pérez, Juan Sebastián Rodríguez León |
| **Date** | 01 de Diciembre de 2026 |
| **Linked User Story / AC** | HU-003 "User Story UNAL-SPACE" — Criterios de Aceptación #1 a #6 |

---

## 1. Overview

**Requirement Statement**
> El sistema deberá permitir a los estudiantes visualizar sus citas agendadas de espacios universitarios en la aplicación Google Calendar, mediante la sincronización con su cuenta de Google.

**Type:** Functional (Filtro de la Tecnología Perfecta: con una computadora perfecta —velocidad infinita, memoria ilimitada, cero fallos— el estudiante seguiría queriendo ver sus citas en su calendario personal. La necesidad no desaparece → funcional. Nótese que *usar Google Calendar API* es una decisión de diseño, no el requerimiento; la necesidad es "ver mis citas en Google Calendar").

**Source / Evidence**
> Deseo expresado por el equipo de UNAL-SPACE de que las citas agendadas puedan verse en Google Calendar. **No hay evidencia primaria referenciada** (acta, entrevista o encuesta); queda registrado en Open Question #1.

**Need**
> Ver las citas agendadas en el campus dentro del calendario que el estudiante ya usa a diario, y recibir recordatorios, para no olvidarlas ni llegar tarde.

**Value / Rationale**
> Centralizar las obligaciones del estudiante en una sola herramienta y reducir citas perdidas (espacios reservados que no se usan), sin obligar al estudiante a copiar manualmente fechas y horas.

---

## 2. Context — A Requirement Rarely Stands Alone

**Business Rule(s)**
> **BR-03.1 — Solo se lleva a Google Calendar una cita vigente de un estudiante conectado.** Una cita se envía al calendario de Google del estudiante solo si (a) su titular tiene una conexión con Google en estado `CONECTADA`, (b) la cita está activa (`PENDIENTE` o `CONFIRMADA`) y (c) todavía no ha terminado. Una cita cancelada, terminada o de un estudiante sin conexión no genera eventos nuevos. *(Agregada en la Entrega 2; ver §8, Registro de cambios.)*
>
> (La regla "UNAL-SPACE es la fuente de verdad" sigue siendo una decisión de diseño, documentada en el Anexo técnico y en ADR-0005, no una regla de negocio.)

**Constraint(s)**
> - **Políticas de Google:** el uso de datos de la cuenta del estudiante se rige por los *Google API Services User Data Policy* (uso limitado de los datos) y los Términos de Servicio de las APIs de Google.
> - **Verificación de la aplicación OAuth:** los permisos (scopes) de Google Calendar que crean o modifican eventos se clasifican como *sensibles*; Google exige verificar la aplicación antes de que cualquier cuenta pueda otorgarle acceso en producción (según la documentación de Google, el proceso suele tomar de 3 a 5 días hábiles).
> - **Protección de datos personales (Colombia):** Ley 1581 de 2012 (habeas data). Requiere política de privacidad y autorización del titular. *(Aplicabilidad exacta por confirmar con la universidad; el equipo no es asesor legal.)*
> - **Administración de Google Workspace de la universidad:** los administradores de una organización pueden restringir el acceso de aplicaciones externas a permisos sensibles. Si UNAL lo restringe, los estudiantes con cuenta institucional no podrán conectar su cuenta (ver Risk y Open Question #4).

**Assumption(s)**
> - Existe (o existirá) un módulo de agendamiento que genera citas con espacio, fecha, hora de inicio y hora de fin. *(No verificado: REQ-01 pospuso las reservas.)*
> - Cada cita tiene un identificador único, análogo al identificador único de espacio (REQ-01).
> - El estudiante tiene una cuenta de Google (personal o institucional) y usa Google Calendar.
> - El estudiante tiene conexión a internet al agendar.
> - La sincronización es **unidireccional**: UNAL-SPACE → Google Calendar. UNAL-SPACE es la fuente de verdad; lo que el estudiante edite directamente en Google Calendar no modifica la cita en el sistema.
> - Existe un backend propio (no solo frontend) capaz de guardar credenciales de forma segura y ejecutar tareas en segundo plano. *(Stack tecnológico aún no definido.)*

**Dependenc(ies)**
> - **Módulo de agendamiento de citas** (creación, reprogramación, cancelación). Aún no especificado; sin él este requerimiento no se puede implementar.
> - **REQ-01:** la ubicación del espacio (edificio y ubicación relativa) se usa como "ubicación" del evento.
> - **Google Calendar API v3** y **Google Cloud Console** (proyecto, pantalla de consentimiento OAuth, credenciales).
> - **Sistema de autenticación de usuarios** de UNAL-SPACE (para asociar la cuenta de Google al estudiante).
> - **Almacenamiento seguro de secretos/tokens** y **cola de tareas** para sincronización en segundo plano.
> - Conexión a internet estable por parte del estudiante.

**Risk(s)**

| Risk | Likelihood | Impact | Mitigation (optional) |
|---|---|---|---|
| El administrador de Google Workspace de la universidad bloquea aplicaciones externas con permisos sensibles | Medio | Alto | Ofrecer la alternativa sin permisos (enlace "Agregar a Google Calendar" / archivo .ics, Fase A). Consultar a la universidad (Open Question #4). |
| La verificación de Google retrasa el lanzamiento o es rechazada | Medio | Alto | Pedir el permiso más estrecho posible, preparar justificación, política de privacidad, dominio verificado y video de demostración con anticipación. Usar modo de pruebas con usuarios de prueba mientras tanto. |
| Eventos duplicados por reintentos o doble clic | Medio | Medio | Identificador de evento determinístico derivado del ID de la cita (idempotencia). |
| El estudiante revoca el acceso o el token expira | Alto | Bajo | Detectar el error, marcar "Reconexión requerida" y mostrar mensaje claro. |
| Exceso de peticiones a la API (cuota) | Bajo | Medio | Sincronización asíncrona con reintentos y espera exponencial; monitorear consumo en Cloud Console. |
| Filtración de tokens de acceso | Bajo | Alto | Tokens solo en backend, cifrados en reposo; nunca en el navegador ni en el repositorio. |
| Google Calendar caído o con fallos | Bajo | Bajo | La cita se agenda igual; la sincronización queda pendiente y se reintenta. |
| Se muestran datos de más en el evento (datos de otros usuarios) | Bajo | Alto | Minimización de datos: solo nombre del espacio, hora, ubicación y enlace a la cita. |

**Open Questions**
> 1. **Evidencia primaria:** ¿De qué entrevista, encuesta o acta sale este deseo? Falta anexar la referencia.
> 2. **Módulo de agendamiento:** ¿Qué requerimiento especifica crear, reprogramar y cancelar citas? Este REQ depende de él.
> 3. **Sentido de la sincronización:** ¿Basta con UNAL-SPACE → Google Calendar (propuesto), o se necesita leer el calendario del estudiante (por ejemplo, para evitar choques de horario)? Leer implica permisos más amplios y verificación más exigente.
> 4. **Cuentas institucionales:** ¿Los estudiantes usarán su correo institucional (@unal.edu.co) o cuentas personales? ¿La universidad restringe aplicaciones de terceros en su Google Workspace?
> 5. **Tipo de plataforma:** ¿UNAL-SPACE es web, móvil nativa o ambas? Cambia el flujo de OAuth (web con backend vs. móvil con enlace de retorno).
> 6. **Sincronización de citas anteriores:** al conectar la cuenta, ¿se sincronizan las citas futuras ya existentes o solo las nuevas?
> 7. **Recordatorios:** ¿cuántos minutos antes debe avisar el evento por defecto (propuesta: 30 min) y puede configurarlo el estudiante?
> 8. **Cuota y volumen esperado:** ¿cuántos estudiantes y citas por día se esperan? Define si la cuota por defecto de la API es suficiente.
> 9. **Stack y alojamiento:** lenguaje, framework, base de datos y servicio de colas/secretos aún no definidos.

---

## 3. Priority & Estimation

**Priority model used:** MoSCoW
**Priority assigned:** (C) Could Have

> Debido a que el valor central de UNAL-SPACE (saber qué es y dónde está un espacio, REQ-01, y si está disponible, REQ-02) no depende de Google Calendar, y a que esta integración requiere un módulo de agendamiento que aún no existe, le asignamos **Could Have**, aceptando el costo de que, mientras no se implemente, los estudiantes tengan que anotar manualmente sus citas. Consideramos asignarle **Should Have**, pero lo descartamos porque el producto entrega su propuesta de valor sin ella y porque implica trabajo externo (verificación de Google, política de privacidad) fuera de nuestro control. Se recomienda implementar primero la **Fase A** (enlace/.ics, sin permisos), de bajo costo, y dejar la **Fase B** (sincronización automática) para cuando exista el agendamiento.

**Estimate (confidence):** Low
> **How sure are we about the size and shape of this work?** Confianza Baja (Low). La llamada a la API en sí es estándar, pero hay incertidumbre alta: el módulo de agendamiento no existe, no sabemos si la universidad restringe apps de terceros, el stack no está definido y la verificación de Google depende de un tercero. La Fase A tiene menor incertidumbre (Medium) que la Fase B (Low).

---

## 4. Representations — Requirement ≠ Representation

### 4.1 User Story

> Como **[estudiante]**,
> quiero **[ver las citas que agendé en UNAL-SPACE dentro de mi Google Calendar]**,
> tal que **[tenga todas mis obligaciones en un solo calendario y reciba recordatorios, para no olvidar ni llegar tarde a mis citas en el campus]**.

### 4.2 Acceptance Criteria

**Scenario 1 — [Conexión de la cuenta de Google]**
> **Given** [que soy un estudiante que quiere ver sus citas en Google Calendar]
> **When** [autorizo la conexión con mi cuenta de Google desde la aplicación]
> **Then** [el sistema muestra los permisos solicitados, indica el estado "Conectado" con la cuenta vinculada y crea el calendario secundario "UNAL-SPACE" en mi Google Calendar.]

**Scenario 2 — [Cita nueva visible en Google Calendar]**
> **Given** [que tengo mi cuenta de Google conectada]
> **When** [agendo una cita para un espacio universitario]
> **Then** [el sistema crea un evento en mi Google Calendar con nombre del espacio, fecha y hora de inicio y fin (America/Bogota), ubicación (edificio y ubicación relativa) y un recordatorio previo.]

**Scenario 3 — [Reprogramación reflejada]**
> **Given** [que tengo una cita ya sincronizada con Google Calendar]
> **When** [reprogramo esa cita en la aplicación]
> **Then** [el sistema actualiza el mismo evento en Google Calendar, sin crear duplicados.]

**Scenario 4 — [Cancelación reflejada]**
> **Given** [que tengo una cita ya sincronizada con Google Calendar]
> **When** [cancelo esa cita en la aplicación]
> **Then** [el sistema elimina el evento correspondiente de mi Google Calendar.]

**Scenario 5 — [Desconexión de la cuenta]**
> **Given** [que tengo mi cuenta de Google conectada]
> **When** [decido desconectarla desde la aplicación]
> **Then** [el sistema revoca el acceso, deja de sincronizar, muestra "No conectado" y conserva mis citas en UNAL-SPACE sin alteraciones.]

**Scenario 6 — [Alternativa sin conectar la cuenta (alternativa)]**
> **Given** [que no quiero conectar mi cuenta de Google o no tengo una]
> **When** [consulto el detalle de una cita agendada]
> **Then** [el sistema ofrece "Agregar a mi calendario": abre Google Calendar con los datos precargados o descarga un archivo .ics, sin pedir permisos sobre mi cuenta.]

**Scenario 7 — [Permisos denegados (excepción)]**
> **Given** [que intento conectar mi cuenta de Google]
> **When** [rechazo la autorización en la pantalla de Google]
> **Then** [el sistema muestra: "No se conectó tu Google Calendar porque no autorizaste el acceso. Tus citas siguen guardadas en UNAL-SPACE." y me permite reintentar o usar la opción "Agregar a mi calendario".]

**Scenario 8 — [Acceso expirado o revocado (excepción)]**
> **Given** [que mi cuenta estaba conectada]
> **When** [el acceso deja de ser válido porque lo revoqué en Google o expiró]
> **Then** [el sistema muestra el estado "Reconexión requerida" y el mensaje: "Tu conexión con Google Calendar ya no es válida. Vuelve a conectar tu cuenta para seguir sincronizando tus citas."]

**Scenario 9 — [Fallo de conexión o timeout (excepción)]**
> **Given** [que agendo una cita con la cuenta conectada]
> **When** [ocurre un fallo de conexión, timeout o caída de la API de Google]
> **Then** [el sistema agenda la cita igualmente, muestra un toast: "Error de conexión. No se pudo sincronizar tu cita con Google Calendar. Revisa tu conexión a internet; reintentaremos automáticamente." y reintenta en segundo plano.]

**Scenario 10 — [Evento eliminado manualmente en Google (alternativa)]**
> **Given** [que borré en Google Calendar el evento de una cita vigente]
> **When** [reprogramo o cancelo esa cita en UNAL-SPACE]
> **Then** [el sistema no muestra errores de código: al reprogramar recrea el evento; al cancelar ignora que ya no existe.]

### 4.3 Use Case

| Field | |
|---|---|
| **Use Case name** | Sincronizar citas agendadas con Google Calendar |
| **Actor** | Estudiante (actores secundarios: Google Calendar API, módulo de agendamiento) |
| **Goal** | Ver las citas agendadas en el Google Calendar personal, con recordatorios |
| **Trigger** | El estudiante conecta su cuenta de Google o agenda, reprograma o cancela una cita |
| **Precondition** | El estudiante está autenticado en la aplicación, tiene conexión a la red y tiene cuenta de Google |

**Main Flow**
> 1. El estudiante selecciona "Conectar Google Calendar" en la aplicación.
> 2. El sistema redirige a la pantalla de consentimiento de Google con el permiso mínimo definido.
> 3. El estudiante autoriza el acceso.
> 4. El sistema guarda de forma segura las credenciales (en el backend) y crea el calendario secundario "UNAL-SPACE".
> 5. El estudiante agenda, reprograma o cancela una cita.
> 6. El sistema encola la sincronización y llama a la Google Calendar API (crear, actualizar o eliminar el evento).
> 7. El sistema marca la cita como "Sincronizada" y el evento aparece en la aplicación Google Calendar del estudiante.

**Alternative Flow**
> - [El estudiante no conecta su cuenta] → [en el detalle de la cita, usa "Agregar a mi calendario" (enlace precargado o .ics) y el flujo termina sin permisos.]
> - [El evento fue borrado manualmente en Google] → [en el paso 6, el sistema recrea el evento (reprogramación) o ignora el evento inexistente (cancelación) y continúa.]

**Exception**
> - [El estudiante deniega los permisos] → [en el paso 3, el sistema muestra el mensaje de permisos denegados y detiene la conexión; las citas siguen funcionando en UNAL-SPACE.]
> - [Acceso expirado o revocado] → [en el paso 6, el sistema marca "Reconexión requerida" y detiene la sincronización hasta que el estudiante reconecte.]
> - [Fallo de conexión, timeout o cuota excedida] → [en el paso 6, el sistema muestra el toast de error, deja la cita en "Sincronización pendiente" y reintenta con espera creciente.]

**Postcondition**
> La cita existe en UNAL-SPACE y, si la cuenta está conectada y no hubo errores, también como evento en el Google Calendar del estudiante; en caso contrario, el estudiante fue informado claramente del estado ("Pendiente", "Reconexión requerida" o "No sincronizada").

**Flow Diagram**

```mermaid
graph TD
    A(["Estudiante agenda, reprograma o cancela una cita"]) --> B{"¿Cuenta de Google conectada?"}

    %% Alternativa sin conexión
    B -- No --> C["Ofrecer 'Agregar a mi calendario' (enlace o .ics)"]
    C --> Z(["Fin del Caso de Uso"])

    %% Flujo principal
    B -- Sí --> D["Encolar sincronización (en segundo plano)"]
    D --> E{"¿Acceso a Google válido?"}

    E -- No --> F["Estado 'Reconexión requerida' + mensaje"]
    F --> Z

    E -- Sí --> G{"¿Error de conexión, timeout o cuota?"}
    G -- Sí --> H["Toast de error + estado 'Pendiente' + reintento con espera creciente"]
    H --> D

    G -- No --> I["Crear, actualizar o eliminar evento en Google Calendar"]
    I --> J["Marcar cita como 'Sincronizada'"]
    J --> K["Evento visible en la app Google Calendar del estudiante"]
    K --> Z

    %% Estilos para diferenciar flujos
    classDef mainFlow fill:#d4edda,stroke:#28a745,stroke-width:2px,color:#000;
    classDef altFlow fill:#fff3cd,stroke:#ffc107,stroke-width:2px,color:#000;
    classDef excFlow fill:#f8d7da,stroke:#dc3545,stroke-width:2px,color:#000;

    class D,I,J,K mainFlow;
    class C altFlow;
    class F,H excFlow;
```

---

## 5. Traceability & Impact

**Backward — why does this requirement exist?**
> Evidencia → Necesidad → Requerimiento. La necesidad ("ver mis citas en mi calendario personal") está identificada, pero la **evidencia primaria aún no está referenciada** (Open Question #1). Se relaciona con REQ-01 (la ubicación del espacio alimenta el evento) y con el módulo de agendamiento que REQ-01 pospuso.

**Forward — what will this affect?**
> Requerimiento → Diseño → Implementación → Pruebas. Se espera que afecte:
> - **Diseño:** modelo de datos (vínculo cita ↔ evento de Google, estado de sincronización, credenciales cifradas), pantalla de "Conectar/Desconectar Google Calendar", indicador de estado de sincronización en la cita, política de privacidad.
> - **Implementación:** flujo OAuth 2.0 en backend, cliente de Google Calendar API, cola de tareas con reintentos, enlace/.ics de respaldo, manejo de errores (Scenarios 7 a 10).
> - **Pruebas:** un caso de prueba por escenario (10 en total) más las pruebas de verificación de HU-003, con cuentas de prueba de Google y la API simulada (mock).
>
> *Se actualizará cuando inicie el trabajo de Diseño.*

**Impact Analysis — if this requirement changes, what else might need to change?**
- [ ] Business Rules
- [x] Constraints
- [x] Dependencies
- [x] Risks
- [x] Acceptance Criteria
- [x] Estimate
- [x] Priority
- [x] Future Design
- [x] Future Tests

> Si se decide leer el calendario del estudiante (Open Question #3) o añadir sincronización bidireccional, cambian las **restricciones** (permisos más amplios, verificación más exigente), los **riesgos** (privacidad), los **criterios de aceptación**, la **estimación**, la **prioridad**, y por tanto el **diseño** y las **pruebas**. Si cambia el agendamiento (por ejemplo, citas recurrentes), cambia el mapeo cita ↔ evento. No hay Reglas de Negocio registradas.

---

## 6. Validation — Quality Gate

- [ ] **Valid?** Falta la evidencia primaria; la necesidad parece real pero no está respaldada.
- [x] **Clear / Unambiguous?** El resultado esperado (ver la cita como evento en Google Calendar) es claro; las ambigüedades restantes (sentido de la sincronización, cuentas institucionales) están registradas como Open Questions.
- [x] **Atomic?** Expresa una sola expectativa: reflejar las citas del sistema en Google Calendar. (Si se agrega lectura del calendario, debe separarse en otro REQ.)
- [ ] **Necessary?** Aporta comodidad y reduce citas perdidas, pero no es esencial para el MVP (Could Have); falta evidencia que lo respalde.
- [ ] **Feasible?** Técnicamente sí (API pública y documentada), pero depende del módulo de agendamiento, de la verificación de Google y de la política de la universidad (Open Questions #2 y #4).
- [x] **Verifiable?** Cada escenario se puede probar con cuentas de prueba y la API simulada; el rendimiento se mide hasta la respuesta de la API.
- [ ] **Consistent?** Por confirmar: REQ-01 pospuso las reservas, de las cuales depende este requerimiento.
- [ ] **Complete enough?** Faltan definir sentido de sincronización, tipo de plataforma, recordatorios y stack.
- [ ] **Traceable?** Falta enlazar la evidencia primaria y el requerimiento del módulo de agendamiento.

> **Qué falta:** las preguntas #1, #2, #3 y #4 envían de vuelta a los stakeholders (incluida la universidad); las #5 a #9 envían a **re-especificar** y decidir en el diseño. Mientras tanto el requerimiento permanece en **Draft**.

---

## 7. Anexo técnico — APIs, servicios, apps y metodología

> Este anexo documenta **cómo** se resolvería el requerimiento y **por qué**, para sustentar las decisiones más adelante. Son decisiones de diseño propuestas, no parte del requerimiento: pueden cambiar sin cambiar el REQ. Las decisiones deben registrarse además como ADR (ver 7.5).

### 7.1 Componentes necesarios

| Componente | Qué es | Para qué lo usamos |
|---|---|---|
| **Google Calendar API v3** (REST, `https://www.googleapis.com/calendar/v3`) | API oficial de Google para leer y escribir calendarios y eventos | Crear el calendario secundario (`calendars.insert`) y crear, actualizar y eliminar eventos (`events.insert`, `events.patch`, `events.delete`) |
| **Google Cloud Console** | Panel de administración de proyectos de Google | Crear el proyecto, habilitar la Calendar API, configurar la pantalla de consentimiento OAuth, crear el *OAuth Client ID* (tipo "Aplicación web") y gestionar la verificación y las cuotas |
| **OAuth 2.0 (flujo de código de autorización + PKCE)** | Protocolo por el que el estudiante autoriza a UNAL-SPACE sin darnos su contraseña | Obtener un *access token* (corta duración) y un *refresh token* (renovación) para actuar sobre su calendario |
| **Google Identity Services (GIS)** | Biblioteca de Google para autenticación/autorización en web | Mostrar el diálogo de consentimiento y obtener el código de autorización que el backend canjea por tokens |
| **Endpoint de revocación de tokens** (`https://oauth2.googleapis.com/revoke`) | Servicio de Google para invalidar un token | Implementar "Desconectar cuenta" (Scenario 5) |
| **Biblioteca cliente oficial de Google** (según el stack: Node.js `googleapis`, Python `google-api-python-client`, Java, etc.) | SDK que envuelve la API REST y la renovación de tokens | Evitar implementar a mano la firma y renovación de peticiones |
| **Aplicación Google Calendar** (Android, iOS, web) | App de consumo del estudiante | No requiere integración propia: los eventos aparecen cuando la cuenta del estudiante está en el dispositivo y el calendario "UNAL-SPACE" está visible |
| **Cola de tareas / trabajos en segundo plano** (por definir: BullMQ, Celery, Cloud Tasks, etc.) | Ejecuta la sincronización fuera de la petición del usuario | Reintentos con espera exponencial; la cita no depende de que Google responda |
| **Gestor de secretos / cifrado en reposo** (por definir: Secret Manager, KMS, etc.) | Guarda credenciales de forma segura | Almacenar el *refresh token* y el *client secret* fuera del código y del navegador |
| **Enlace de plantilla de Google Calendar** (`https://calendar.google.com/calendar/render?action=TEMPLATE&...`) | URL que abre Google Calendar con un evento precargado | Fase A y Scenario 6: sin OAuth, sin verificación |
| **Archivo iCalendar `.ics`** (estándar RFC 5545) | Formato universal de eventos | Respaldo para quien no usa Google, o desea importar a otro calendario |

### 7.2 Permiso (scope) de OAuth recomendado

Principio de Google: solicitar el **permiso más estrecho posible**; si se pide uno más amplio de lo necesario, Google puede exigir reducirlo durante la verificación.

| Opción | Scope | Qué permite | Decisión |
|---|---|---|---|
| **A (recomendada)** | `https://www.googleapis.com/auth/calendar.app.created` | Crear calendarios secundarios y gestionar eventos **solo en ellos** | ✅ Es el más estrecho: no vemos ni tocamos el resto de calendarios del estudiante, y el estudiante puede ocultar o borrar el calendario "UNAL-SPACE" fácilmente |
| B (alternativa) | `https://www.googleapis.com/auth/calendar.events.owned` | Ver, crear, modificar y eliminar eventos en los calendarios propios del estudiante | Solo si se exige que las citas aparezcan en el calendario principal; acceso más amplio |
| Descartado | `.../auth/calendar` o `.../auth/calendar.events` | Acceso amplio a todos los calendarios y eventos | ❌ Más permisos de los necesarios; mayor riesgo y fricción en la verificación |

> Por verificar en la *Data Access page* de Cloud Console: la clasificación (sensible / no sensible) del scope elegido en el momento de implementar, ya que Google puede cambiarla.

### 7.3 Alternativas evaluadas

| Alternativa | Decisión | Razón |
|---|---|---|
| **OAuth 2.0 + Calendar API v3, sincronización unidireccional** | ✅ **Elegida (Fase B)** | Automática, controlada por el estudiante, revocable, estándar oficial |
| **Enlace de plantilla + archivo .ics (sin API)** | ✅ **Elegida (Fase A y respaldo)** | Sin permisos, sin verificación, sin tokens; costo mínimo, pero es manual (un clic por cita) y no se actualiza si la cita cambia |
| **Cuenta de servicio (service account) escribiendo en calendarios de estudiantes** | ❌ Descartada | Una cuenta de servicio solo accede a calendarios compartidos con ella; escribir en el calendario de cualquier usuario exigiría *delegación de dominio*, que solo puede otorgar el administrador de Workspace de la universidad |
| **Calendario único de UNAL-SPACE al que se suscribe el estudiante (feed ICS/CalDAV)** | ❌ Descartada para el MVP | Exige administrar un calendario con todos los estudiantes (privacidad) y Google actualiza las suscripciones con retraso |
| **Sincronización bidireccional (notificaciones push / `events.watch`)** | ❌ Fuera de alcance (Won't, por ahora) | Requiere permisos más amplios, un endpoint público HTTPS y renovación de canales; agrega complejidad sin necesidad actual (Open Question #3) |
| **Complemento de Calendar (Add-on) / Google Workspace Marketplace** | ❌ Descartada | Exige publicación en el Marketplace y no se necesita para este caso |
| **Apps Script** | ❌ Descartada | No es adecuada para un sistema con backend propio, usuarios múltiples y trazabilidad |

### 7.4 Diseño de la integración (resumen)

**Decisión central:** UNAL-SPACE es la **fuente de verdad**; Google Calendar es una **copia de lectura** (sincronización unidireccional).

**Mapeo cita → evento de Google:**

| Campo del evento | Valor |
|---|---|
| `summary` | "Cita UNAL-SPACE: {nombre del espacio}" |
| `location` | Edificio y ubicación relativa (REQ-01) |
| `start` / `end` | `dateTime` en formato RFC 3339 con `timeZone: "America/Bogota"` |
| `description` | Datos de la cita y enlace de vuelta a la cita en UNAL-SPACE (sin datos de otros usuarios) |
| `reminders` | `useDefault: false` con un recordatorio emergente (propuesta: 30 min antes; Open Question #7) |
| `extendedProperties.private` | `{ "unalSpaceCitaId": "<id de la cita>" }` para vincular evento ↔ cita |
| `id` del evento | Identificador **determinístico** derivado del ID de la cita (la API acepta ids propios con caracteres `a-v` y `0-9`, longitud 5 a 1024). Si se repite la creación, Google responde `409` y no se duplica (idempotencia) |

**Operaciones:**

| Acción en UNAL-SPACE | Llamada a Google |
|---|---|
| Conectar cuenta | OAuth (código → tokens) + `calendars.insert` ("UNAL-SPACE", zona America/Bogota) |
| Agendar cita | `events.insert` |
| Reprogramar cita | `events.patch` (mismo evento) |
| Cancelar cita | `events.delete` (si responde `404` o `410`, se ignora) |
| Desconectar cuenta | Endpoint de revocación + borrar tokens locales |

**Manejo de respuestas de la API:**

| Respuesta | Acción |
|---|---|
| `401` / `invalid_grant` | Acceso revocado o expirado → estado "Reconexión requerida" |
| `403` (`rateLimitExceeded`, `userRateLimitExceeded`) y `429` | Reintento con espera exponencial; estado "Pendiente" |
| `404` / `410` | Evento borrado en Google → recrear (reprogramar) o ignorar (cancelar) |
| `409` | Evento ya existe (idempotencia) → tratar como éxito |
| `5xx` o timeout | Reintento con espera exponencial; toast al estudiante |

**Flujo de autorización:**

```mermaid
sequenceDiagram
    actor E as Estudiante
    participant F as UNAL-SPACE (cliente)
    participant B as UNAL-SPACE (backend)
    participant G as Google (OAuth + Calendar API)

    E->>F: Conectar Google Calendar
    F->>G: Pantalla de consentimiento (scope mínimo)
    G-->>E: ¿Autorizas a UNAL-SPACE?
    E->>G: Autoriza
    G-->>F: Código de autorización
    F->>B: Envía código
    B->>G: Canjea código por tokens (secreto solo en backend)
    G-->>B: Access token + refresh token
    B->>B: Cifra y guarda refresh token
    B->>G: calendars.insert ("UNAL-SPACE")
    B-->>F: Estado "Conectado"
    Note over E,G: Cada cita nueva, reprogramada o cancelada → cola de tareas → events.insert / patch / delete
```

**Seguridad y privacidad:**
- Credenciales (*client secret*, *refresh tokens*) **solo en el backend**, cifradas en reposo; nunca en el repositorio de GitHub (usar variables de entorno o gestor de secretos y `.gitignore`).
- Flujo de código de autorización con **PKCE** y parámetro `state` contra falsificación de peticiones.
- Pedir permisos de forma **incremental**: no pedir acceso a Google hasta que el estudiante pulse "Conectar".
- Uso limitado de los datos: los datos de Google solo se usan para mostrar las citas al estudiante; nada de publicidad ni venta a terceros.
- Política de privacidad pública y dominio verificado (requisitos de la verificación de Google).
- Registro (logs) sin tokens ni datos personales innecesarios.

### 7.5 Metodología propuesta

1. **Registrar decisiones (ADR).** Crear `docs/adr/ADR-001-sincronizacion-google-calendar.md` con contexto, decisión (OAuth + API, unidireccional, scope `calendar.app.created`), alternativas (tabla 7.3) y consecuencias. Es el documento con el que se sustenta la decisión.
2. **Resolver Open Questions bloqueantes** (#1 a #4) con docentes/stakeholders antes de comprometer alcance.
3. **Spike técnico (prueba de concepto corta, con límite de tiempo):** probar con una cuenta de prueba el ciclo conectar → crear → actualizar → eliminar evento, y confirmar el scope, la clasificación de verificación y las cuotas vigentes en la documentación de Google.
4. **Proyectos de Google Cloud separados** por entorno (desarrollo, pruebas y producción), cada uno con su propio *OAuth Client ID*.
5. **Entrega por fases (incremental):**
   - **Fase A:** botón "Agregar a mi calendario" (enlace + .ics). Sin permisos ni verificación. Cubre Scenario 6.
   - **Fase B:** conexión OAuth y sincronización unidireccional (Scenarios 1 a 5 y 7 a 10).
   - **Fase C (opcional):** pruebas de mayor alcance, panel de estado de sincronización, recordatorio configurable.
6. **Verificación de Google en paralelo a la Fase B:** mientras tanto, usar el modo de pruebas con usuarios de prueba (tiene límites en cantidad de usuarios y vigencia de tokens; confirmar valores en la documentación vigente). Preparar con tiempo: dominio verificado, política de privacidad, justificación del scope y video de demostración. Considerar el tiempo del proceso en la planeación.
7. **Estrategia de pruebas:**
   - Unitarias: mapeo cita → evento, generación del ID determinístico, lógica de reintentos.
   - Integración: API de Google **simulada (mock)** para todos los códigos de respuesta de 7.4 (401, 403, 404, 409, 429, 5xx).
   - Extremo a extremo (manual o automatizada): cuenta de Google de prueba verificando el evento en la app móvil y web.
   - Un caso de prueba por cada escenario (10) y por cada prueba de verificación de HU-003.
8. **Definición de Hecho (DoD):** criterios de aceptación pasan; sin secretos en el repositorio; errores con mensajes definidos; ADR actualizado; trazabilidad REQ-03 ↔ HU-003 ↔ pruebas actualizada; documentación de configuración (cómo crear el proyecto de Cloud y las credenciales).
9. **Trazabilidad:** etiquetar *commits* y *pull requests* con `REQ-03` / `HU-003`; actualizar la sección 5 al iniciar Diseño.

### 7.6 Fuentes oficiales para sustentar el diseño

- Google Calendar API – Autorización y scopes: https://developers.google.com/calendar/api/auth
- Google Calendar API – Referencia de eventos: https://developers.google.com/calendar/api/v3/reference/events
- Verificación de scopes sensibles: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- OAuth 2.0 para aplicaciones web de servidor: https://developers.google.com/identity/protocols/oauth2/web-server
- Estándar iCalendar (RFC 5545): https://datatracker.ietf.org/doc/html/rfc5545

> Los enlaces y valores específicos (scopes, cuotas, tiempos de verificación) deben re-validarse al iniciar la implementación, porque Google puede modificarlos.

---

## 8. Registro de cambios

| Fecha | Cambio | Motivo | Dónde se aplica |
|---|---|---|---|
| 2026-12-09 | Se agrega la regla de negocio **BR-03.1** (antes: "N/A — none identified"). | La Entrega 2 exige defender un flujo con una regla de negocio verificable. La regla ya estaba implementada (trigger `fn_encolar_sync_calendario` y `GoogleCalendarService.isReservationSchedulable`), pero no estaba registrada en el requerimiento. | `database/06_google_calendar_sync.sql` (trigger `fn_encolar_sync_calendario` y función `fn_resincronizar_citas`), `backend/src/features/google-calendar-sync/google-calendar.service.ts` (`isReservationSchedulable`), pruebas en `docs/delivery-2/README.md` |
| 2026-12-09 | Se eligen para la Entrega 2 el **Escenario 2** (flujo principal) y el **Escenario 7** (rechazo). | Lo pide el enunciado de la Entrega 2 (§2.1). Los escenarios no cambian. | `docs/delivery-2/README.md` |

El texto anterior de este documento no se reescribió: el cambio queda registrado aquí y en el historial de Git.
