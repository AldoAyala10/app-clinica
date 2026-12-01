const {
  onDocumentCreated,
  onDocumentWritten,
} = require('firebase-functions/v2/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const { initializeApp } = require('firebase-admin/app');
const {
  FieldValue,
  Timestamp,
  getFirestore,
} = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const {
  calculateTurnsAhead,
  ticketsApproachingTurn,
} = require('./queue_logic');
const {
  CLINIC_TIME_ZONE,
  appointmentStart,
  canNotifyAppointmentDelay,
  clinicDateKey,
  isUpcomingAppointmentToday,
  reminderIsDue,
  shouldNotifyConfirmation,
} = require('./appointment_logic');

initializeApp();

const db = getFirestore();
const clinicDoctors = {
  d1: 'Dr. Carlos Sandoval',
  d2: 'Dra. Sofía Vega',
  d3: 'Dr. Roberto Mendoza',
};

exports.updateQueuePositions = onDocumentWritten(
  { document: 'queueTickets/{ticketId}', region: 'us-central1' },
  async (event) => {
    const before = event.data?.before;
    const after = event.data?.after;
    if (!after?.exists) return;

    const ticket = after.data();
    const previousStatus = before?.exists ? before.data().status : null;
    const affectsQueue =
      (!before?.exists && ticket.status === 'waiting') ||
      (previousStatus === 'waiting' && ticket.status !== 'waiting');
    if (!affectsQueue || typeof ticket.queueKey !== 'string') return;

    const snapshot = await db
      .collection('queueTickets')
      .where('queueKey', '==', ticket.queueKey)
      .get();
    const positions = calculateTurnsAhead(
      snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
    );
    const batch = db.batch();
    const notify = ticketsApproachingTurn(positions);
    let hasPositionUpdates = false;

    for (const position of positions) {
      const current = snapshot.docs.find((doc) => doc.id === position.id);
      if (!current) continue;
      if (current.data().turnsAhead !== position.turnsAhead) {
        batch.update(current.ref, { turnsAhead: position.turnsAhead });
        hasPositionUpdates = true;
      }
    }

    if (hasPositionUpdates) await batch.commit();
    await Promise.all(
      notify.map((position) =>
        sendApproachingTurnNotification(ticket.queueKey, position),
      ),
    );
  },
);

exports.notifyQueueTicketWhenDeviceRegisters = onDocumentCreated(
  {
    document: 'users/{uid}/pushTokens/{tokenId}',
    region: 'us-central1',
  },
  async (event) => {
    const patientId =
      typeof event.data?.data().token === 'string' ? event.params.uid : null;
    if (!patientId) return;
    const snapshot = await db
      .collection('queueTickets')
      .where('patientId', '==', patientId)
      .get();
    await Promise.all(
      snapshot.docs
        .filter(
          (doc) =>
            doc.data().status === 'waiting' &&
            doc.data().turnsAhead === 2 &&
            typeof doc.data().queueKey === 'string',
        )
        .map((doc) =>
          sendApproachingTurnNotification(doc.data().queueKey, {
            id: doc.id,
            patientId,
            number: doc.data().number,
          }),
        ),
    );
  },
);

exports.notifyAppointmentConfirmed = onDocumentWritten(
  { document: 'appointments/{appointmentId}', region: 'us-central1' },
  async (event) => {
    const before = event.data?.before;
    const after = event.data?.after;
    if (!after?.exists) return;

    const previousStatus = before?.exists ? before.data().status : null;
    const appointment = after.data();
    if (
      !shouldNotifyConfirmation(previousStatus, appointment.status) ||
      typeof appointment.patientId !== 'string' ||
      !appointment.patientId
    ) {
      return;
    }

    await sendAppointmentNotificationOnce(
      `${event.params.appointmentId}_confirmed`,
      appointment.patientId,
      {
        type: 'appointment_confirmed',
        appointmentId: event.params.appointmentId,
        title: 'Cita confirmada',
        body: 'Tu cita odontológica fue confirmada. Consulta la app para ver los detalles.',
      },
    );
  },
);

exports.sendAppointmentReminders = onSchedule(
  {
    schedule: 'every 5 minutes',
    timeZone: CLINIC_TIME_ZONE,
    region: 'us-central1',
  },
  async () => {
    const now = new Date();
    const appointments = await db
      .collection('appointments')
      .where('date', '>=', new Date(now.getTime() - 36 * 60 * 60 * 1000))
      .where('date', '<=', new Date(now.getTime() + 36 * 60 * 60 * 1000))
      .get();

    for (const doc of appointments.docs) {
      const appointment = doc.data();
      if (
        !['pendiente', 'confirmada'].includes(appointment.status) ||
        typeof appointment.patientId !== 'string' ||
        !appointment.patientId
      ) {
        continue;
      }

      try {
        if (!reminderIsDue(appointment, now)) continue;
        const start = appointmentStart(appointment.date, appointment.time);
        await sendAppointmentNotificationOnce(
          `${doc.id}_reminder_${start.getTime()}`,
          appointment.patientId,
          {
            type: 'appointment_reminder',
            appointmentId: doc.id,
            title: 'Recordatorio de cita',
            body: 'Tu cita odontológica es en dos horas. Consulta la app para ver los detalles.',
          },
        );
      } catch (error) {
        logger.warn('No se pudo procesar el recordatorio de la cita.', {
          appointmentId: doc.id,
          error,
        });
      }
    }
  },
);

exports.notifyAppointmentDelay = onCall(
  { region: 'us-central1', timeoutSeconds: 120 },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError('unauthenticated', 'Inicia sesión para continuar.');
    }

    const doctorId = request.data?.doctorId;
    if (typeof doctorId !== 'string' || !clinicDoctors[doctorId]) {
      throw new HttpsError('invalid-argument', 'Selecciona un odontólogo válido.');
    }

    const userSnapshot = await db.collection('users').doc(uid).get();
    const user = userSnapshot.data();
    const role = user?.role;
    const assignedDoctorId =
      user?.doctorId ??
      Object.entries(clinicDoctors).find(([, name]) => name === user?.name)?.[0];
    if (!canNotifyAppointmentDelay(role, doctorId, assignedDoctorId)) {
      throw new HttpsError(
        'permission-denied',
        'Solo el personal autorizado puede notificar retrasos.',
      );
    }

    const now = new Date();
    const dateKey = clinicDateKey(now);
    const snapshot = await db
      .collection('appointments')
      .where('doctorId', '==', doctorId)
      .get();
    const patientIds = new Set();
    for (const doc of snapshot.docs) {
      const appointment = doc.data();
      if (
        !['pendiente', 'confirmada'].includes(appointment.status) ||
        typeof appointment.patientId !== 'string' ||
        !appointment.patientId
      ) {
        continue;
      }
      try {
        if (
          isUpcomingAppointmentToday(appointment, now)
        ) {
          patientIds.add(appointment.patientId);
        }
      } catch (error) {
        logger.warn('Se omitió una cita con fecha u hora no válida.', {
          appointmentId: doc.id,
          error,
        });
      }
    }

    const delivery = db
      .collection('delayNotifications')
      .doc(`${doctorId}_${dateKey}`);
    const claimed = await db.runTransaction(async (transaction) => {
      const existing = await transaction.get(delivery);
      const data = existing.data();
      if (data?.status === 'sent') {
        return {
          claimed: false,
          sentPatients: data.sentPatients ?? 0,
          affectedPatients: data.affectedPatients ?? 0,
        };
      }
      if (data?.status === 'sending') {
        const claimedAt = data.claimedAt?.toDate?.().getTime() ?? 0;
        if (Date.now() - claimedAt < 5 * 60 * 1000) {
          return {
            claimed: false,
            sentPatients: 0,
            affectedPatients: data.affectedPatients ?? 0,
          };
        }
      }
      transaction.set(delivery, {
        status: 'sending',
        doctorId,
        date: dateKey,
        requestedBy: uid,
        affectedPatients: patientIds.size,
        claimedAt: Timestamp.fromDate(new Date()),
      });
      return {
        claimed: true,
        sentPatients: 0,
        affectedPatients: patientIds.size,
      };
    });
    if (!claimed.claimed) {
      return {
        alreadyNotified: true,
        notifiedPatients: claimed.sentPatients,
        affectedPatients: claimed.affectedPatients,
      };
    }

    let notifiedPatients = 0;
    try {
      const patients = [...patientIds];
      for (let offset = 0; offset < patients.length; offset += 50) {
        const batch = patients.slice(offset, offset + 50);
        const results = await Promise.all(
          batch.map((patientId) =>
            sendPushToPatient(patientId, {
              type: 'appointment_delay',
              doctorId,
              date: dateKey,
              title: 'Aviso de retraso',
              body: 'El odontólogo tiene un retraso en la agenda. Tu cita de hoy podría iniciar más tarde.',
            }),
          ),
        );
        notifiedPatients += results.filter(Boolean).length;
      }
      await delivery.update({
        status: 'sent',
        affectedPatients: patientIds.size,
        notifiedPatients,
        sentPatients: notifiedPatients,
        completedAt: FieldValue.serverTimestamp(),
      });
      return {
        alreadyNotified: false,
        notifiedPatients,
        affectedPatients: patientIds.size,
      };
    } catch (error) {
      await delivery.update({
        status: 'failed',
        completedAt: FieldValue.serverTimestamp(),
        error: String(error),
      });
      logger.error('No se pudo enviar el aviso de retraso.', {
        doctorId,
        error,
      });
      throw new HttpsError('internal', 'No se pudo enviar el aviso de retraso.');
    }
  },
);

async function sendAppointmentNotificationOnce(deliveryId, patientId, payload) {
  const delivery = db
    .collection('appointmentNotificationDeliveries')
    .doc(deliveryId);
  const claimed = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(delivery);
    const data = snapshot.data();
    if (data?.status === 'sent' || data?.status === 'skipped') return false;
    if (data?.status === 'sending') {
      const claimedAt = data.claimedAt?.toDate?.().getTime() ?? 0;
      if (Date.now() - claimedAt < 5 * 60 * 1000) return false;
    }
    transaction.set(delivery, {
      status: 'sending',
      patientId,
      claimedAt: Timestamp.fromDate(new Date()),
    });
    return true;
  });
  if (!claimed) return;

  try {
    const sent = await sendPushToPatient(patientId, payload);
    await delivery.update({
      status: sent ? 'sent' : 'skipped',
      completedAt: FieldValue.serverTimestamp(),
    });
  } catch (error) {
    await delivery.update({
      status: 'failed',
      completedAt: FieldValue.serverTimestamp(),
      error: String(error),
    });
    logger.error('No se pudo enviar la notificación de la cita.', {
      patientId,
      appointmentId: payload.appointmentId,
      type: payload.type,
      error,
    });
    throw error;
  }
}

async function sendPushToPatient(patientId, payload) {
  const tokenSnapshot = await db
    .collection('users')
    .doc(patientId)
    .collection('pushTokens')
    .get();
  const tokenDocs = tokenSnapshot.docs.filter(
    (doc) => typeof doc.data().token === 'string' && doc.data().token,
  );
  if (tokenDocs.length === 0) return false;

  let successCount = 0;
  for (let offset = 0; offset < tokenDocs.length; offset += 500) {
    const tokenBatch = tokenDocs.slice(offset, offset + 500);
    const response = await getMessaging().sendEachForMulticast({
      tokens: tokenBatch.map((doc) => doc.data().token),
      notification: { title: payload.title, body: payload.body },
      data: Object.fromEntries(
        Object.entries(payload)
          .filter(([key]) => key !== 'title' && key !== 'body')
          .map(([key, value]) => [key, String(value)]),
      ),
      android: {
        priority: 'high',
        notification: { channelId: 'appointment_alerts' },
      },
      apns: { payload: { aps: { sound: 'default' } } },
    });
    successCount += response.successCount;

    const invalidTokens = [];
    response.responses.forEach((result, index) => {
      if (
        !result.success &&
        [
          'messaging/invalid-registration-token',
          'messaging/registration-token-not-registered',
        ].includes(result.error?.code)
      ) {
        invalidTokens.push(tokenBatch[index].ref.delete());
      }
    });
    await Promise.all(invalidTokens);
    if (response.failureCount > 0) {
      logger.warn('Algunos dispositivos no recibieron la notificación.', {
        patientId,
        type: payload.type,
        failureCount: response.failureCount,
      });
    }
  }
  return successCount > 0;
}

async function sendApproachingTurnNotification(queueKey, ticket) {
  const deliveryId = `${queueKey}_${ticket.id}`;
  const delivery = db.collection('notificationDeliveries').doc(deliveryId);
  const claimed = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(delivery);
    const data = snapshot.data();
    if (data?.status === 'sent' || data?.status === 'skipped') return false;
    if (data?.status === 'sending') {
      const claimedAt = data.claimedAt?.toDate?.().getTime() ?? 0;
      if (Date.now() - claimedAt < 5 * 60 * 1000) return false;
    }
    transaction.set(delivery, {
      status: 'sending',
      claimedAt: FieldValue.serverTimestamp(),
      ticketId: ticket.id,
      queueKey,
    });
    return true;
  });
  if (!claimed) return;

  try {
    const tokenSnapshot = await db
      .collection('users')
      .doc(ticket.patientId)
      .collection('pushTokens')
      .get();
    const tokenDocs = tokenSnapshot.docs.filter(
      (doc) => typeof doc.data().token === 'string',
    );
    if (tokenDocs.length === 0) {
      await delivery.update({
        status: 'pending',
        completedAt: FieldValue.serverTimestamp(),
      });
      return;
    }

    for (let offset = 0; offset < tokenDocs.length; offset += 500) {
      const tokenBatch = tokenDocs.slice(offset, offset + 500);
      const response = await getMessaging().sendEachForMulticast({
        tokens: tokenBatch.map((doc) => doc.data().token),
        notification: {
          title: 'Próximo turno',
          body: '¡Prepárate! Faltan pocos turnos para que seas atendido.',
        },
        data: {
          type: 'queue_approaching',
          queueKey,
          ticketId: ticket.id,
          number: String(ticket.number),
          turnsAhead: '2',
        },
        android: {
          priority: 'high',
          notification: { channelId: 'queue_alerts' },
        },
        apns: {
          payload: { aps: { sound: 'default' } },
        },
      });

      const invalidTokens = [];
      response.responses.forEach((result, index) => {
        if (
          !result.success &&
          ['messaging/invalid-registration-token', 'messaging/registration-token-not-registered'].includes(
            result.error?.code,
          )
        ) {
          invalidTokens.push(tokenBatch[index].ref.delete());
        }
      });
      await Promise.all(invalidTokens);
      if (response.failureCount > 0) {
        logger.warn('Algunos dispositivos no recibieron la alerta de turno.', {
          ticketId: ticket.id,
          failureCount: response.failureCount,
        });
      }
    }
    await delivery.update({ status: 'sent', completedAt: FieldValue.serverTimestamp() });
  } catch (error) {
    await delivery.update({
      status: 'failed',
      completedAt: FieldValue.serverTimestamp(),
      error: String(error),
    });
    logger.error('No se pudo enviar la alerta push del turno.', {
      ticketId: ticket.id,
      error,
    });
    throw error;
  }
}
