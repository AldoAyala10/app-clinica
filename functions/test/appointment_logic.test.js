const assert = require('node:assert/strict');
const {
  appointmentStart,
  canNotifyAppointmentDelay,
  clinicDateKey,
  isUpcomingAppointmentToday,
  reminderAt,
  reminderIsDue,
  shouldNotifyConfirmation,
} = require('../appointment_logic');

const appointment = {
  date: new Date('2030-07-09T06:00:00.000Z'),
  time: '10:30 AM',
  status: 'confirmada',
};

assert.equal(
  appointmentStart(appointment.date, appointment.time).toISOString(),
  '2030-07-09T16:30:00.000Z',
);
assert.equal(clinicDateKey(appointment.date), '2030-07-09');
assert.equal(shouldNotifyConfirmation('pendiente', 'confirmada'), true);
assert.equal(shouldNotifyConfirmation('confirmada', 'confirmada'), false);
assert.equal(canNotifyAppointmentDelay('receptionist', 'd2'), true);
assert.equal(canNotifyAppointmentDelay('doctor', 'd1', 'd2'), false);
assert.equal(canNotifyAppointmentDelay('patient', 'd1'), false);
assert.equal(
  isUpcomingAppointmentToday(
    appointment,
    new Date('2030-07-09T15:00:00.000Z'),
  ),
  true,
);
assert.equal(
  isUpcomingAppointmentToday(
    { ...appointment, status: 'cancelada' },
    new Date('2030-07-09T15:00:00.000Z'),
  ),
  false,
);
assert.equal(
  reminderAt(appointment).toISOString(),
  '2030-07-09T14:30:00.000Z',
);
assert.equal(
  reminderIsDue(appointment, new Date('2030-07-09T14:35:00.000Z')),
  true,
);
assert.equal(
  reminderIsDue(appointment, new Date('2030-07-09T14:45:00.000Z')),
  false,
);
assert.throws(
  () => appointmentStart(appointment.date, '25:90'),
  /Appointment time is invalid/,
);

const earlyAppointment = {
  ...appointment,
  time: '01:00 AM',
};
assert.equal(
  reminderAt(earlyAppointment).toISOString(),
  '2030-07-09T06:00:00.000Z',
);
console.log('appointment_logic tests passed');
