import 'package:app_clinica/models/appointment.dart';
import 'package:app_clinica/services/google_calendar_service.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  Appointment appointmentAt(String time) => Appointment(
    id: 'appointment-1',
    patientName: 'Paciente de prueba',
    doctorName: 'Odontóloga de prueba',
    office: 'Consultorio 2',
    specialty: 'Ortodoncia',
    date: DateTime(2030, 7, 9),
    time: time,
    status: AppointmentStatus.pendiente,
    notes: 'Información clínica que no debe enviarse',
  );

  test(
    'crea el horario Calendar en RFC3339, respetando medianoche y mediodía',
    () {
      final midnight = GoogleCalendarService.eventBodyFor(
        appointmentAt('12:00 AM'),
      );
      final noon = GoogleCalendarService.eventBodyFor(
        appointmentAt('12:00 PM'),
      );

      expect(
        (midnight['start'] as Map<String, String>)['dateTime'],
        matches(RegExp(r'^2030-07-09T00:00:00[+-]\d{2}:\d{2}$')),
      );
      expect(
        (noon['start'] as Map<String, String>)['dateTime'],
        matches(RegExp(r'^2030-07-09T12:00:00[+-]\d{2}:\d{2}$')),
      );
    },
  );

  test('incluye odontólogo, consultorio y recordatorio predeterminado sin '
      'datos personales del paciente', () {
    final body = GoogleCalendarService.eventBodyFor(appointmentAt('10:30 AM'));

    expect(body['summary'], 'Cita odontológica con Odontóloga de prueba');
    expect(body['location'], 'Consultorio 2');
    expect(body['reminders'], {'useDefault': true});
    expect(body['visibility'], 'private');
    expect(body['description'], contains('Consultorio 2'));
    expect(body['description'], contains('Odontóloga de prueba'));
    expect(body.toString(), isNot(contains('Paciente de prueba')));
    expect(body.toString(), isNot(contains('Información clínica')));
    expect(body.toString(), isNot(contains('Ortodoncia')));
  });

  test('rechaza horarios fuera del formato admitido por las citas', () {
    expect(
      () => GoogleCalendarService.eventBodyFor(appointmentAt('25:90')),
      throwsFormatException,
    );
  });
}
