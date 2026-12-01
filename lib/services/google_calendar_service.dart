import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;

import '../models/appointment.dart';

class CalendarIntegrationException implements Exception {
  const CalendarIntegrationException(
    this.message, {
    this.userCancelled = false,
  });

  final String message;
  final bool userCancelled;

  @override
  String toString() => message;
}

class GoogleCalendarEventLink {
  const GoogleCalendarEventLink({
    required this.eventId,
    required this.accountFingerprint,
  });

  final String eventId;
  final String accountFingerprint;
}

class _CalendarApiResponse {
  const _CalendarApiResponse(this.response, this.accountFingerprint);

  final http.Response response;
  final String accountFingerprint;
}

class GoogleCalendarService {
  GoogleCalendarService._();

  static final GoogleCalendarService instance = GoogleCalendarService._();
  static const _scopes = [
    'https://www.googleapis.com/auth/calendar.events.owned',
  ];
  static const _eventsEndpoint =
      'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  static Future<void>? _initialization;
  static GoogleSignInAccount? _account;
  static Future<GoogleSignInAccount>? _accountAuthentication;

  Future<GoogleCalendarEventLink> createAppointmentEvent(
    Appointment appointment,
  ) async {
    final result = await _request(
      http.post,
      Uri.parse(_eventsEndpoint),
      body: jsonEncode(eventBodyFor(appointment)),
    );
    dynamic data;
    try {
      data = jsonDecode(result.response.body);
    } on FormatException {
      throw const CalendarIntegrationException(
        'Google Calendar devolvió una respuesta no válida.',
      );
    }
    if (data is! Map<String, dynamic> ||
        data['id'] is! String ||
        (data['id'] as String).isEmpty) {
      throw const CalendarIntegrationException(
        'Google Calendar no devolvió el identificador de la cita.',
      );
    }
    return GoogleCalendarEventLink(
      eventId: data['id'] as String,
      accountFingerprint: result.accountFingerprint,
    );
  }

  Future<void> updateAppointmentEvent(
    String eventId,
    Appointment appointment, {
    required DateTime date,
    required String time,
    required String accountFingerprint,
  }) async {
    final uri = Uri.parse('$_eventsEndpoint/${Uri.encodeComponent(eventId)}');
    await _request(
      http.patch,
      uri,
      body: jsonEncode(eventBodyFor(appointment, date: date, time: time)),
      expectedAccountFingerprint: accountFingerprint,
    );
  }

  Future<void> deleteAppointmentEvent(
    String eventId, {
    required String accountFingerprint,
  }) async {
    final uri = Uri.parse('$_eventsEndpoint/${Uri.encodeComponent(eventId)}');
    await _request(
      http.delete,
      uri,
      acceptNotFound: true,
      expectedAccountFingerprint: accountFingerprint,
    );
  }

  static Map<String, Object> eventBodyFor(
    Appointment appointment, {
    DateTime? date,
    String? time,
  }) {
    final start = _appointmentStart(
      date ?? appointment.date,
      time ?? appointment.time,
    );
    final end = start.add(const Duration(hours: 1));
    final location = appointment.office.trim();

    return {
      'summary': 'Cita odontológica con ${appointment.doctorName}',
      'description': [
        'Cita odontológica programada.',
        'Odontólogo: ${appointment.doctorName}',
        if (location.isNotEmpty) 'Consultorio: $location',
      ].join('\n'),
      if (location.isNotEmpty) 'location': location,
      'start': {'dateTime': _toRfc3339(start)},
      'end': {'dateTime': _toRfc3339(end)},
      'visibility': 'private',
      'reminders': {'useDefault': true},
    };
  }

  Future<_CalendarApiResponse> _request(
    Future<http.Response> Function(
      Uri, {
      Map<String, String>? headers,
      Object? body,
      Encoding? encoding,
    })
    send,
    Uri uri, {
    String? body,
    bool acceptNotFound = false,
    String? expectedAccountFingerprint,
  }) async {
    try {
      if (expectedAccountFingerprint != null &&
          expectedAccountFingerprint.isEmpty) {
        throw const CalendarIntegrationException(
          'No se encontró la cuenta Google vinculada a este evento.',
        );
      }
      if (!GoogleSignIn.instance.supportsAuthenticate()) {
        throw const CalendarIntegrationException(
          'Google Calendar solo está disponible en la aplicación móvil.',
        );
      }
      _initialization ??= GoogleSignIn.instance.initialize();
      await _initialization;
      final account = await _getAccount(
        expectedAccountFingerprint: expectedAccountFingerprint,
      );
      final accountFingerprint = sha256
          .convert(utf8.encode(account.id))
          .toString();
      if (expectedAccountFingerprint != null &&
          accountFingerprint != expectedAccountFingerprint) {
        throw const CalendarIntegrationException(
          'Selecciona la misma cuenta Google que usaste al agregar el evento.',
        );
      }
      final auth =
          await account.authorizationClient.authorizationForScopes(_scopes) ??
          await account.authorizationClient.authorizeScopes(_scopes);
      final response = await send(
        uri,
        headers: {
          'Authorization': 'Bearer ${auth.accessToken}',
          'Content-Type': 'application/json',
        },
        body: body,
      ).timeout(const Duration(seconds: 20));
      if ((response.statusCode >= 200 && response.statusCode < 300) ||
          (acceptNotFound && response.statusCode == 404)) {
        return _CalendarApiResponse(response, accountFingerprint);
      }
      throw CalendarIntegrationException(
        _messageForStatus(response.statusCode),
      );
    } on GoogleSignInException catch (error) {
      if (error.code == GoogleSignInExceptionCode.canceled) {
        throw const CalendarIntegrationException(
          'No se autorizó el acceso a Google Calendar.',
          userCancelled: true,
        );
      }
      throw CalendarIntegrationException(
        'No se pudo autorizar Google Calendar. Revisa la configuración de la '
        'cuenta e inténtalo de nuevo (${error.code.name}).',
      );
    } on CalendarIntegrationException {
      rethrow;
    } on FormatException {
      rethrow;
    } on http.ClientException {
      throw const CalendarIntegrationException(
        'No se pudo conectar con Google Calendar. Revisa tu conexión e '
        'inténtalo de nuevo.',
      );
    } on TimeoutException {
      throw const CalendarIntegrationException(
        'Google Calendar tardó demasiado en responder. Inténtalo de nuevo.',
      );
    } on PlatformException {
      throw const CalendarIntegrationException(
        'No se pudo iniciar la autorización de Google. Revisa la configuración '
        'OAuth de Android.',
      );
    } on MissingPluginException {
      throw const CalendarIntegrationException(
        'Google Calendar no está disponible en esta plataforma.',
      );
    } on UnimplementedError {
      throw const CalendarIntegrationException(
        'Google Calendar no está disponible en esta plataforma.',
      );
    }
  }

  Future<GoogleSignInAccount> _getAccount({
    String? expectedAccountFingerprint,
  }) async {
    final cached = _account;
    if (cached != null &&
        (expectedAccountFingerprint == null ||
            sha256.convert(utf8.encode(cached.id)).toString() ==
                expectedAccountFingerprint)) {
      return cached;
    }

    final authentication = _accountAuthentication ??= GoogleSignIn.instance
        .authenticate(scopeHint: _scopes);
    try {
      final account = await authentication;
      _account = account;
      return account;
    } finally {
      if (identical(_accountAuthentication, authentication)) {
        _accountAuthentication = null;
      }
    }
  }

  static DateTime _appointmentStart(DateTime date, String time) {
    final match = RegExp(
      r'^(\d{1,2}):(\d{2})\s*(AM|PM)$',
      caseSensitive: false,
    ).firstMatch(time.trim());
    if (match == null) {
      throw FormatException('Formato de hora no válido: $time');
    }

    final hour12 = int.parse(match.group(1)!);
    final minute = int.parse(match.group(2)!);
    if (hour12 < 1 || hour12 > 12 || minute > 59) {
      throw FormatException('Formato de hora no válido: $time');
    }
    final period = match.group(3)!.toUpperCase();
    final hour = (hour12 % 12) + (period == 'PM' ? 12 : 0);
    return DateTime(date.year, date.month, date.day, hour, minute);
  }

  static String _toRfc3339(DateTime dateTime) {
    final offset = dateTime.timeZoneOffset;
    final sign = offset.isNegative ? '-' : '+';
    final absoluteOffset = offset.abs();
    final offsetHours = absoluteOffset.inHours.toString().padLeft(2, '0');
    final offsetMinutes = (absoluteOffset.inMinutes % 60).toString().padLeft(
      2,
      '0',
    );
    final date = dateTime.toIso8601String().substring(0, 19);
    return '$date$sign$offsetHours:$offsetMinutes';
  }

  static String _messageForStatus(int statusCode) => switch (statusCode) {
    401 => 'La autorización de Google caducó. Vuelve a intentarlo.',
    403 =>
      'Google Calendar rechazó el acceso. Verifica que la API esté habilitada '
          'y que hayas concedido el permiso.',
    404 => 'No se encontró el evento de Google Calendar.',
    429 =>
      'Google Calendar está recibiendo demasiadas solicitudes. '
          'Inténtalo más tarde.',
    _ => 'Google Calendar respondió con un error ($statusCode).',
  };
}
