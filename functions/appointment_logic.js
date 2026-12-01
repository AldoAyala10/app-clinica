const CLINIC_TIME_ZONE = 'America/Mexico_City';
const REMINDER_LEAD_MS = 2 * 60 * 60 * 1000;
const REMINDER_WINDOW_MS = 10 * 60 * 1000;
const CLINIC_DOCTOR_IDS = new Set(['d1', 'd2', 'd3']);

const clinicDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLINIC_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function asDate(value) {
  const date =
    value instanceof Date
      ? value
      : typeof value?.toDate === 'function'
        ? value.toDate()
        : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new TypeError('Appointment date is invalid.');
  }
  return date;
}

function clinicDateKey(value) {
  const parts = clinicDateFormatter.formatToParts(asDate(value));
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function appointmentStart(dateValue, timeValue) {
  const date = asDate(dateValue);
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(
    String(timeValue ?? '').trim(),
  );
  if (!match) throw new TypeError('Appointment time is invalid.');

  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  if (hour12 < 1 || hour12 > 12 || minute > 59) {
    throw new TypeError('Appointment time is invalid.');
  }
  const hour = (hour12 % 12) + (match[3].toUpperCase() === 'PM' ? 12 : 0);
  return new Date(date.getTime() + (hour * 60 + minute) * 60 * 1000);
}

function shouldNotifyConfirmation(previousStatus, nextStatus) {
  return nextStatus === 'confirmada' && previousStatus !== 'confirmada';
}

function canNotifyAppointmentDelay(role, doctorId, assignedDoctorId) {
  return (
    ['doctor', 'admin', 'receptionist'].includes(role) &&
    CLINIC_DOCTOR_IDS.has(doctorId) &&
    (role !== 'doctor' || assignedDoctorId === doctorId)
  );
}

function isUpcomingAppointmentToday(appointment, now) {
  return (
    ['pendiente', 'confirmada'].includes(appointment.status) &&
    clinicDateKey(appointment.date) === clinicDateKey(now) &&
    appointmentStart(appointment.date, appointment.time) > now
  );
}

function reminderAt(appointment) {
  const dayStart = asDate(appointment.date);
  const start = appointmentStart(appointment.date, appointment.time);
  return new Date(
    Math.max(start.getTime() - REMINDER_LEAD_MS, dayStart.getTime()),
  );
}

function reminderIsDue(appointment, now) {
  const start = appointmentStart(appointment.date, appointment.time);
  const reminder = reminderAt(appointment);
  return (
    clinicDateKey(start) === clinicDateKey(now) &&
    clinicDateKey(reminder) === clinicDateKey(start) &&
    reminder.getTime() <= now.getTime() &&
    now.getTime() - reminder.getTime() <= REMINDER_WINDOW_MS
  );
}

module.exports = {
  CLINIC_TIME_ZONE,
  appointmentStart,
  canNotifyAppointmentDelay,
  clinicDateKey,
  isUpcomingAppointmentToday,
  reminderAt,
  reminderIsDue,
  shouldNotifyConfirmation,
};
