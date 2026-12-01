# Clínica Dental

Aplicación Flutter con autenticación y persistencia de citas y pacientes en Firebase.

## Acceso de doctor / administrador

La app no incluye credenciales de administrador de prueba. Crea el usuario en
Firebase Authentication y agrega en Firestore un documento `users/{uid}` con
`role: "doctor"`, `name` y `email`. En el inicio de sesión selecciona **Doctor**;
ese rol abre el dashboard con pacientes, agenda e inventario. Las cuentas creadas
desde el formulario de registro quedan como pacientes.

Para probar el listado global, registra pacientes o créalos desde el botón `+`
del tab **Pacientes**. El buscador filtra por nombre o correo y la lista pagina
de ocho en ocho. Para probar HU-10, entra con una cuenta de paciente, abre
**Mis Citas**, toca una cita activa y elige **Cancelar** o **Reprogramar**.
El historial pasado aparece en **Mis Citas > Historial** y desde **Mi Perfil**.

## Panel web (administración, recepción y odontología)

El panel es un segundo punto de entrada del mismo proyecto Flutter
(`lib/main_admin.dart`) y comparte modelos, repositorio y Firebase con la app.

```sh
flutter run -d chrome -t lib/main_admin.dart
flutter build web -t lib/main_admin.dart -o build/web_admin
```

Crea el usuario en Firebase Authentication y su documento `users/{uid}` con
`name`, `email` y `role`. Para odontología, agrega también `doctorId` con el id
del odontólogo (`d1`, `d2` o `d3`) para abrir automáticamente su fila:

| Rol | `role` | Qué puede hacer en el panel |
|---|---|---|
| Administrador | `admin` | Pacientes, citas y turnos |
| Recepción | `receptionist` | Citas y turnos |
| Odontólogo | `doctor` | Llamar y cerrar turnos desde la vista web |

La vista **Turnos** genera números secuenciales por odontólogo y día. Recepción
puede registrar una llegada sin cita o marcar la llegada de una cita de hoy; el
ticket conserva su origen y pasa por los estados `waiting` (en espera),
`inService` (en atención), `served` (atendido) y `cancelled` (cancelado). El
odontólogo llama al siguiente turno y marca el actual como atendido antes de
continuar. La asignación usa transacciones de Firestore e impide números
duplicados cuando hay altas simultáneas.

El turno actual se publica en `queueBoards/{doctorId}_YYYY-MM-DD`. El endpoint
REST de Firestore es:

```text
https://firestore.googleapis.com/v1/projects/{projectId}/databases/(default)/documents/queueBoards/{doctorId}_{YYYY-MM-DD}
```

El documento contiene únicamente el número y estado del turno actual, sin
información personal. Puede consultarse por REST y observarse en vivo con el
listener de Firestore (`snapshots()` / `onSnapshot`). Las reglas permiten su
lectura pública y restringen las escrituras a doctores y personal; los tickets
con nombres permanecen privados. Despliega las reglas actualizadas antes de
habilitar la función en producción:

```sh
firebase deploy --only firestore:rules
```

### Mi Turno y notificaciones push (Sprint 8)

Al registrar la llegada desde una cita vinculada a una cuenta, el ticket queda
asociado a su `patientId`. **Mi Turno** escucha el ticket propio y el tablero
público en tiempo real; los demás tickets y sus datos personales siguen
privados. Cloud Functions actualiza el número de personas que esperan delante
del paciente y envía el mensaje **“¡Prepárate! Faltan pocos turnos para que
seas atendido.”** al llegar a exactamente dos turnos de espera. Llegadas sin
cita no pueden recibir push si no están asociadas a una cuenta.

La app registra los tokens FCM del dispositivo en
`users/{uid}/pushTokens/{tokenHash}`. Las notificaciones se muestran como
notificación local en primer plano y como notificación FCM del sistema en
segundo plano o con la app cerrada. Se requiere permitir notificaciones en el
dispositivo; en iOS también configurar una clave APNs en Firebase y habilitar
Push Notifications para el identificador de la app en Apple Developer y Xcode,
con perfiles de firma que incluyan el entitlement `aps-environment`.

Las Cloud Functions también notifican al paciente cuando una cita pasa a
confirmada y envían un recordatorio dos horas antes (en la zona
`America/Mexico_City`). En el panel, recepción puede elegir un odontólogo en
**Citas** y el odontólogo lo tiene preseleccionado en **Turnos**; **Notificar
retraso** avisa a los pacientes con cita pendiente o confirmada que aún no
inicia ese día. Para evitar envíos repetidos, el backend registra un único
aviso de retraso diario por odontólogo. Solo llegan push a cuentas con token
FCM activo en el dispositivo.

Después de publicar los índices, reglas y backend en el proyecto Firebase:

```sh
npm --prefix functions install
npm --prefix functions test
firebase deploy --only firestore:rules,firestore:indexes,functions
```

Las Cloud Functions de segunda generación y el programador de recordatorios
requieren que el proyecto Firebase tenga habilitado el plan Blaze con una
cuenta de facturación. En Spark se pueden compilar y probar localmente, pero
no se activan en producción hasta completar ese requisito.

La recepción real de notificaciones en primer plano, segundo plano y con la
app cerrada debe verificarse en dispositivos Android/iOS con permisos y
credenciales APNs/FCM configurados; `flutter test` no puede simular esos
servicios del sistema.

Las cuentas de administración y recepción no pueden entrar a la app móvil. La
baja de un paciente es lógica (`active: false`): deja de aparecer y no se le
agendan citas, pero conserva su historial y se puede reactivar. Al crear o
modificar una cita, el panel marca los horarios ocupados del odontólogo; cada
odontólogo tiene su consultorio, así que un horario libre también garantiza el
consultorio.

En la app móvil, el paciente encuentra su **carnet digital con QR** en
**Mi Perfil > Mi carnet digital** (US04). El QR contiene
`clinica-dental:paciente:{id}`; recepción puede pegar ese texto o el ID en el
buscador de Pacientes del panel. **Mis Citas** (US06) muestra fecha, hora,
odontólogo y consultorio, y avisa cuando no hay red y muestra la copia guardada.

### Google Calendar (API de terceros)

Al confirmarse una cita, **Mis Citas** la sincroniza automáticamente con el
calendario principal de Google; la primera vez solicita autorización OAuth.
El evento incluye fecha, hora, odontólogo, consultorio y los recordatorios
predeterminados del calendario. La app del teléfono lo mostrará si esa cuenta
Google está sincronizada con el dispositivo. Si se rechaza el permiso o falla
la conexión, la cita sigue funcionando y se puede usar la acción manual en el
detalle de la cita. El paciente también puede quitar el evento desde allí.
Al quitarlo, se desactiva la sincronización automática de esa cita; volver a
agregarlo manualmente reactiva la sincronización.
La app limita el acceso a
`calendar.events.owned` (eventos de calendarios propiedad de esa cuenta). El
evento se actualiza al reprogramar y se elimina al cancelar la cita; el ID
remoto y una huella SHA-256 de la cuenta quedan ligados a la cita del paciente
en Firestore para impedir editar/eliminar el evento desde otra cuenta. No se
almacenan tokens ni el correo Google. El evento no incluye nombre del paciente,
motivo, tratamiento ni notas clínicas. La autorización se solicita en el
dispositivo del paciente; si la cita se confirma mientras la app está cerrada,
la sincronización se completa al abrir la app y aceptar el permiso.

Para habilitarlo en un proyecto Firebase/Google Cloud:

1. Habilita **Google Calendar API** en Google Cloud Console.
2. Configura la pantalla de consentimiento OAuth y agrega los correos de prueba
   mientras la publicación siga en modo de pruebas.
3. En Google Auth Platform, crea un cliente OAuth Android para el paquete
   `com.labstock.app_clinica` con la huella SHA-1 de depuración; agrega otra
   huella/cliente para la firma de producción cuando corresponda. Crea también
   un cliente OAuth web, necesario para que Google Sign-In obtenga el acceso a
   Calendar. Esto es independiente del proveedor de autenticación de Firebase:
   la app puede seguir usando correo y contraseña.
4. Incluye ambos IDs en `android/app/google-services.json`: Android como
   `client_type: 1` y web como `client_type: 3`. Comprueba que Gradle genere
   `default_web_client_id` con el ID web. No agregues secretos OAuth ni tokens
   al repositorio.
5. Instala/ejecuta la app en Android, agenda una cita como paciente y
   confírmala desde el panel. Concede el permiso solicitado y comprueba el
   evento y su recordatorio predeterminado en el calendario de la cuenta
   elegida. Prueba también quitarlo, reprogramar y cancelar una cita.
6. Despliega las reglas de Firestore que autorizan el vínculo privado y la
   preferencia de sincronización de cada evento:
   `firebase deploy --only firestore:rules`.

Sin clientes OAuth válidos, API habilitada y consentimiento concedido, la
integración devuelve un error visible; las citas y el resto de Firebase siguen
funcionando. Antes de liberar públicamente, configura/verifica el consentimiento
OAuth para el alcance Calendar en Google Cloud.

## Ejecutar y comprobar

```sh
flutter pub get
flutter test
flutter run -d chrome
```

El flujo de GitHub Actions ejecuta `flutter test` antes de compilar el APK de
depuración en push y pull request hacia `main`. Los archivos de la carpeta
`Sprint2_LoginApp_patch` son una copia histórica: la app y el pipeline se
ejecutan desde la raíz de este repositorio.
