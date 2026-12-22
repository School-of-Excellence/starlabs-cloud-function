const commonService = require('./service');
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require('firebase-admin');
const { Buffer } = require('buffer');
const axios = require('axios');
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getAuth } = require("firebase-admin/auth");
const { defineSecret } = require("firebase-functions/params");
const { getFirestore, FieldValue, Filter } = require("firebase-admin/firestore");
const Razorpay = require("razorpay");
const crypto = require("crypto");

// ── Secrets ───────────────────────────────────────────────────────────────
// Configure with: firebase functions:secrets:set RAZORPAY_KEY_ID
//                 firebase functions:secrets:set RAZORPAY_KEY_SECRET
// const RAZORPAY_KEY_ID = defineSecret("RAZORPAY_KEY_ID");
// const RAZORPAY_KEY_SECRET = defineSecret("RAZORPAY_KEY_SECRET");
// exports.workshopconfiguration = onDocumentUpdated(
//   {
//     document: "/workshopconfiguration/{docid}",
//     memory: "512MiB",
//     timeoutSeconds: 300
//   },
//   async (snapshotdata) => {
// // exports.workshopconfiguration = onDocumentUpdated("/workshopconfiguration/{docid}", async (snapshotdata) => {
//   var snapshot = snapshotdata.data;
//   var oldData = snapshot.before.data();
//   var newData = snapshot.after.data();
//   if (newData.triggerFunction !== true) return;
//   const db = admin.firestore();
//   try {
//     const workshopRef = snapshot.after.ref;
//     const changes = {};
//     for (const key of Object.keys(newData)) {
//       if (JSON.stringify(newData[key]) !== JSON.stringify(oldData[key])) {
//         changes[key] = newData[key];
//       }
//     }
//     if (Object.keys(changes).length === 0) {
//       console.log("No changes");
//       return;
//     }
//     const participantWorkshopdoc = await db.collection('participant workshop').where('workshopref', '==', workshopRef).get();
//     if (participantWorkshopdoc.empty) {
//       console.log("No participants found");
//       return;
//     }
//     const batch = db.batch();
//     participantWorkshopdoc.forEach(participantDoc => {
//       const participantData = participantDoc.data();
//       const finalChanges = { ...changes };
//       if (changes.challenges && participantData.challenges) {
//         const participantOuterMap = {};
//         (participantData.challenges || []).forEach(participantChallenge => {
//           if (participantChallenge.challengeid) {
//             participantOuterMap[participantChallenge.challengeid] = participantChallenge;
//           }
//         });
//         finalChanges.challenges = changes.challenges.map((workshopdoc) => {
//           const matchedParticipantItem = workshopdoc.challengeid ? (participantOuterMap[workshopdoc.challengeid] || null) : null;
//           const mergedItem = { ...workshopdoc };
//           if (matchedParticipantItem) {
//             Object.keys(matchedParticipantItem).forEach(key => {
//               if (key === 'challenges') return;
//               if (!(key in workshopdoc)) {
//                 mergedItem[key] = matchedParticipantItem[key];
//               }
//             });
//           }
//           if (workshopdoc.challenges && Array.isArray(workshopdoc.challenges)) {
//             const participantInnerMap = {};
//             ((matchedParticipantItem && matchedParticipantItem.challenges) || []).forEach(participantInnerChallenge => {
//               if (participantInnerChallenge.challengeid) {
//                 participantInnerMap[participantInnerChallenge.challengeid] = participantInnerChallenge;
//               }
//             });
//             const hasNewInnerChallenge = workshopdoc.challenges.some(workshopConfigChallenge =>
//               !workshopConfigChallenge.challengeid || !participantInnerMap[workshopConfigChallenge.challengeid]
//             );

//             if (hasNewInnerChallenge && mergedItem.status === 'completed') {
//               delete mergedItem.status;
//             }
//             mergedItem.challenges = workshopdoc.challenges.map((workshopConfigChallenge) => {
//               const matchedInner = workshopConfigChallenge.challengeid ? (participantInnerMap[workshopConfigChallenge.challengeid] || null) : null;
//               const mergedChallenge = { ...workshopConfigChallenge };
//               if (matchedInner) {
//                 Object.keys(matchedInner).forEach(key => {
//                   if (!(key in workshopConfigChallenge)) {
//                     mergedChallenge[key] = matchedInner[key];
//                   }
//                 });
//               }
//               return mergedChallenge;
//             });
//           }
//           return mergedItem;
//         });
//       }
//       batch.set(participantDoc.ref, finalChanges, { merge: true });
//     });

//     await batch.commit();
//     console.log('Updated');
//   } catch (error) {
//     console.error("Error:", error);
//   }
// });
// exports.workshopconfiguration = onDocumentUpdated(
//   {
//     document: "/workshopconfiguration/{docid}",
//     memory: "2GiB",
//     timeoutSeconds: 300
//   },
//   async (snapshotdata) => {
//     var snapshot = snapshotdata.data;
//     var oldData = snapshot.before.data();
//     var newData = snapshot.after.data();
//     if (newData.triggerFunction !== true) return;
//     const db = admin.firestore();

//     try {
//       const workshopRef = snapshot.after.ref;
//       const scalarChanges = {};
//       let challengesChanged = false;

//       for (const key of Object.keys(newData)) {
//         if (key === 'challenges') {
//           if (JSON.stringify(newData[key]) !== JSON.stringify(oldData[key])) {
//             challengesChanged = true;
//           }
//           continue;
//         }
//         if (JSON.stringify(newData[key]) !== JSON.stringify(oldData[key])) {
//           scalarChanges[key] = newData[key];
//         }
//       }

//       const hasScalarChanges = Object.keys(scalarChanges).length > 0;

//       if (!hasScalarChanges && !challengesChanged) {
//         console.log("No changes detected");
//         return;
//       }

//       const participantWorkshopdoc = await db
//         .collection('participant workshop')
//         .where('workshopref', '==', workshopRef)
//         .get();

//       if (participantWorkshopdoc.empty) {
//         console.log("No participants found");
//         return;
//       }

//       console.log(`Processing ${participantWorkshopdoc.size} participants`);
//       let successCount = 0;
//       let errorCount = 0;

//       const participantDocs = [];
//       participantWorkshopdoc.forEach(doc => participantDocs.push(doc));
//       const PARALLEL_BATCH = 10;

//       for (let i = 0; i < participantDocs.length; i += PARALLEL_BATCH) {
//         const slice = participantDocs.slice(i, i + PARALLEL_BATCH);

//         await Promise.all(slice.map(async (participantDoc) => {
//           try {
//             const participantData = participantDoc.data();
//             const updatePayload = {};
//             if (hasScalarChanges) {
//               Object.assign(updatePayload, scalarChanges);
//             }
//             if (challengesChanged && newData.challenges) {
//               const participantOuterMap = {};
//               (participantData.challenges || []).forEach(participantChallenge => {
//                 if (participantChallenge.challengeid) {
//                   participantOuterMap[participantChallenge.challengeid] = participantChallenge;
//                 }
//               });

//               const mergedChallenges = newData.challenges.map((workshopdoc) => {
//                 const matchedParticipantItem = workshopdoc.challengeid
//                   ? (participantOuterMap[workshopdoc.challengeid] || null)
//                   : null;
//                 const mergedItem = { ...workshopdoc };
//                 if (matchedParticipantItem) {
//                   Object.keys(matchedParticipantItem).forEach(key => {
//                     if (key === 'challenges') return;
//                     if (!(key in workshopdoc)) {
//                       mergedItem[key] = matchedParticipantItem[key];
//                     }
//                   });
//                 }
//                 if (workshopdoc.challenges && Array.isArray(workshopdoc.challenges)) {
//                   const participantInnerMap = {};
//                   ((matchedParticipantItem && matchedParticipantItem.challenges) || []).forEach(
//                     participantInnerChallenge => {
//                       if (participantInnerChallenge.challengeid) {
//                         participantInnerMap[participantInnerChallenge.challengeid] = participantInnerChallenge;
//                       }
//                     }
//                   );
//                   const hasNewInnerChallenge = workshopdoc.challenges.some(
//                     workshopConfigChallenge =>
//                       !workshopConfigChallenge.challengeid ||
//                       !participantInnerMap[workshopConfigChallenge.challengeid]
//                   );
//                   if (hasNewInnerChallenge && mergedItem.status === 'completed') {
//                     delete mergedItem.status;
//                   }

//                   mergedItem.challenges = workshopdoc.challenges.map((workshopConfigChallenge) => {
//                     const matchedInner = workshopConfigChallenge.challengeid
//                       ? (participantInnerMap[workshopConfigChallenge.challengeid] || null)
//                       : null;

//                     const mergedChallenge = { ...workshopConfigChallenge };
//                     if (matchedInner) {
//                       Object.keys(matchedInner).forEach(key => {
//                         if (!(key in workshopConfigChallenge)) {
//                           mergedChallenge[key] = matchedInner[key];
//                         }
//                       });
//                     }
//                     return mergedChallenge;
//                   });
//                 }

//                 return mergedItem;
//               });

//               updatePayload.challenges = mergedChallenges;
//             }
//             const payloadSize = JSON.stringify(updatePayload).length;
//             console.log(`Participant ${participantDoc.id}: payload ~${Math.round(payloadSize / 1024)}KB`);

//             if (payloadSize > 900000) {
//               console.error(`Participant ${participantDoc.id} payload too large (${payloadSize} bytes) — skipping. Consider moving challenges to a subcollection.`);
//               errorCount++;
//               return;
//             }
//             await participantDoc.ref.set(updatePayload, { merge: true });
//             successCount++;

//           } catch (err) {
//             console.error(`Failed to update participant ${participantDoc.id}:`, err.message);
//             errorCount++;
//           }
//         }));

//         console.log(`Progress: ${Math.min(i + PARALLEL_BATCH, participantDocs.length)}/${participantDocs.length}`);
//       }

//       console.log(`Done — ${successCount} updated, ${errorCount} failed`);

//     } catch (error) {
//       console.error("Fatal error:", error);
//     }
//   }
// );
exports.workshopconfiguration = onDocumentUpdated(
  {
    document: "/workshopconfiguration/{docid}",
    memory: "1GiB",
    timeoutSeconds: 300
  },
  async (snapshotdata) => {
    const snapshot = snapshotdata.data;
    const oldData = snapshot.before.data();
    const newData = snapshot.after.data();
    if (newData.triggerFunction !== true) return;
    const db = admin.firestore();
    try {
      const workshopRef = snapshot.after.ref;
      const scalarChanges = {};
      let challengesChanged = false;

      for (const key of Object.keys(newData)) {
        if (key === 'challenges') {
          if (JSON.stringify(newData[key]) !== JSON.stringify(oldData[key])) {
            challengesChanged = true;
          }
          continue;
        }
        if (JSON.stringify(newData[key]) !== JSON.stringify(oldData[key])) {
          scalarChanges[key] = newData[key];
        }
      }

      if (!Object.keys(scalarChanges).length && !challengesChanged) {
        console.log("No changes detected");
        return;
      }
      const participantSnapshot = await db
        .collection('participant workshop')
        .where('workshopref', '==', workshopRef)
        .get();

      if (participantSnapshot.empty) {
        console.log("No participants found");
        return;
      }
      const participantDocs = participantSnapshot.docs;
      console.log(`Processing ${participantDocs.length} participants`);
      const newChallengesMap = {};
      if (challengesChanged && newData.challenges) {
        newData.challenges.forEach(challenge => {
          if (challenge.challengeid) {
            newChallengesMap[challenge.challengeid] = challenge;
          }
        });
      }
      function buildMergedChallenges(participantData) {
        const participantOuterMap = {};
        (participantData.challenges || []).forEach(c => {
          if (c.challengeid) participantOuterMap[c.challengeid] = c;
        });

        return newData.challenges.map((workshopChallenge) => {
          const participantMatch = workshopChallenge.challengeid
            ? (participantOuterMap[workshopChallenge.challengeid] || null)
            : null;
          const mergedItem = { ...workshopChallenge };
          if (participantMatch) {
            Object.keys(participantMatch).forEach(key => {
              if (key === 'challenges') return;
              if (!(key in workshopChallenge)) {
                mergedItem[key] = participantMatch[key];
              }
            });
          }
          if (Array.isArray(workshopChallenge.challenges)) {
            const participantInnerMap = {};
            ((participantMatch && participantMatch.challenges) || []).forEach(inner => {
              if (inner.challengeid) participantInnerMap[inner.challengeid] = inner;
            });
            const hasNewInner = workshopChallenge.challenges.some(
              wc => !wc.challengeid || !participantInnerMap[wc.challengeid]
            );
            if (hasNewInner && mergedItem.status === 'completed') {
              delete mergedItem.status;
            }

            mergedItem.challenges = workshopChallenge.challenges.map((innerChallenge) => {
              const innerMatch = innerChallenge.challengeid
                ? (participantInnerMap[innerChallenge.challengeid] || null)
                : null;
              const mergedInner = { ...innerChallenge };
              if (innerMatch) {
                Object.keys(innerMatch).forEach(key => {
                  if (!(key in innerChallenge)) {
                    mergedInner[key] = innerMatch[key];
                  }
                });
              }
              return mergedInner;
            });
          }

          return mergedItem;
        });
      }
      const PARALLEL_BATCH = 25;
      let successCount = 0;
      let errorCount = 0;

      for (let i = 0; i < participantDocs.length; i += PARALLEL_BATCH) {
        const chunk = participantDocs.slice(i, i + PARALLEL_BATCH);

        await Promise.all(chunk.map(async (participantDoc) => {
          try {
            const participantData = participantDoc.data();
            const updatePayload = { ...scalarChanges };

            if (challengesChanged && newData.challenges) {
              updatePayload.challenges = buildMergedChallenges(participantData);
            }

            await participantDoc.ref.set(updatePayload, { merge: true });
            successCount++;
          } catch (err) {
            console.error(`Failed: ${participantDoc.id} — ${err.message}`);
            errorCount++;
          }
        }));

        console.log(`Progress: ${Math.min(i + PARALLEL_BATCH, participantDocs.length)}/${participantDocs.length}`);
      }

      console.log(`Done ${successCount} updated, ${errorCount} failed`);

    } catch (error) {
      console.error("Fatal error:", error);
    }
  }
);
async function getProfileData(profileId) {
  if (!profileId) {
    console.log("No profileId provided");
    return null;
  }
  const db = admin.firestore();
  let profileSnap = await db.collection("profile_data").doc(profileId).get();
  if (profileSnap.exists) {
    return profileSnap.data();
  }
  let newUserSnap = await db.collection("new_user_data").doc(profileId).get();
  if (newUserSnap.exists) {
    console.log("newUserSnap console",newUserSnap);
    // const data = newUserSnap.data()
    // data['number'] = data['phonenumber']
    return newUserSnap.data();
  }

  console.log("loggg", profileId);
  return null;
}
/**
 * A WhatsApp template variable value WATI will accept. WhatsApp rejects any
 * value with a line break, a tab or more than 4 spaces in a row (WATI answers
 * 400 and nothing is sent) — so CMS text written as paragraphs, like a
 * workshop's `enrollwattimessage`, is joined into one line: every run of
 * whitespace becomes a single space.
 */
function watiTemplateValue(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}
exports.watiTemplateValue = watiTemplateValue;

async function sendWatiWorkshopMessage({ profileID, profileName, workshopName, workshopId, message, message2 }) {
  var apikey = null;
  var serverid = null;

  await admin.firestore().collection("classify").doc("eventwati").get().then((wati) => {
    if (wati.exists) {
      const watiData = wati.data();
      apikey = watiData['apikey'];
      serverid = watiData['serverid'];
    }
  });

  const WATI_BASE_URL = `https://live-mt-server.wati.io/${serverid}`;
  const WATI_API_TOKEN = apikey;

  const workshopurl = commonService.production
    ? `https://eiflix.com/web/workshop/${workshopId}`
    : `https://eiflix-workshop.web.app/workshop/${workshopId}`;

  // profile_data first, then new_user_data (a new user's profile lives there).
  const profileData = await getProfileData(profileID);
  const phonenumber = profileData?.['number'] ?? profileData?.['phonenumber'];

  const endpoint = `${WATI_BASE_URL}/api/v1/sendTemplateMessage?whatsappNumber=${phonenumber}`;
  const headers = {
    'Authorization': `Bearer ${WATI_API_TOKEN}`,
    'Content-Type': 'application/json',
  };
  const data = {
    // template_name: 'vantage__poin_confirmation_message',
    template_name : 'workshop_evergreen_auto_3variable_reminder',
    // template_name : 'workshop_auto_3variable',
    broadcast_name: 'WorkshopEvergreenEiflix',
    // The day's texts are typed in text boxes: WhatsApp refuses a value with a line break.
    parameters: [
      { name: 'name', value: watiTemplateValue(profileName) },
      { name: 'message', value: watiTemplateValue(message) },
      { name: '1', value: watiTemplateValue(message2) },
      { name: 'link', value: watiTemplateValue(workshopurl) },
    ]
  };

  console.log("endpoint", endpoint);
  console.log("data", data);

  const response = await axios.post(endpoint, data, { headers });
  console.log('Message sent successfully:', response.data);
  return response.data;
}
exports.workshopenrolledwatti = onDocumentCreated(
  "workshop participant enrolled/{docid}",
  async (event) => {
    const snapshot = event.data;
    if (!snapshot) {
      console.log("No data, exiting.");
      return;
    }

    const newData = snapshot.data();

    try {
      const profile = await getProfileData(newData.profileid);
      let referreduser = null;
      if (newData.referringuser != null) {
        referreduser = await getProfileData(newData.referringuser);
      }
      if (!profile) return;
      
      // if (!newData['profileid']) {
      //   console.log("profileid not found"); 
      //   return;
      // }
      // const profileSnap = await admin.firestore()
      //   .collection("profile_data")
      //   .doc(newData['profileid'])
      //   .get();

      // if (!profileSnap.exists) {
      //   console.log("Profile not found for:", newData['profileid']);
      //   return;
      // }

      // const profile = profileSnap.data();
      console.log("Profile console for mobile number",profile);
      if (newData?.status === 'enrolled' || newData?.status === 'enrollednotstarted') {

      var apikey = null;
      var serverid = null;
      await admin.firestore().collection("classify").doc("eventwati").get().then((wati) => {
        if (wati.exists) {
          const watiData = wati.data();
          apikey = watiData['apikey'];
          serverid = watiData['serverid'];
        }
      })

        const WATI_BASE_URL = `https://live-mt-server.wati.io/${serverid}`;
        const WATI_API_TOKEN = apikey;
        let workshopName = "Workshop";
        let messageText = "";
        let workshopurl = "";
        let workshopId = "";
        // The workshopconfiguration doc id: workshopsettings/{it} holds the chosen enrolment email.
        let workshopDocId = "";
        let slackchannel = "";
        if (newData['workshopref']) {
          const workshopSnap = await newData['workshopref'].get();
          if (workshopSnap.exists) {
            const workshopData = workshopSnap.data();
            workshopName = workshopData?.detailpage?.title || "Workshop";
            messageText = workshopData?.enrollwattimessage || "";
            slackchannel = workshopData?.workshopactivitychannel || null;
            workshopId = workshopData?.docid || workshopSnap.id;
            workshopDocId = workshopSnap.id;
            workshopurl = commonService.production
              ? `https://eiflix.com/web/workshop/${workshopData?.docid}`
              : `https://eiflix-workshop.web.app/workshop/${workshopData?.docid}`;
          }
        }
        try {
          let url;
          if (slackchannel === 'workshop-subscriber-activity') {
            url = commonService.production ? await commonService.getWebhookUrl("slackWorkshopsubscribersactivity") : await commonService.getWebhookUrl("slackDevTest");
          } else if (slackchannel === 'workshop-logs') {
            url = commonService.production ? await commonService.getWebhookUrl("slackWorkshopQandA") : await commonService.getWebhookUrl("slackDevTest");
          }
          if (url) {
            const webhook = new commonService.IncomingWebhook(url);
            let message = referreduser ?  `🚀 *${profile['name']}* just Enrolled *${workshopName}*! 🌱 Referred by *${referreduser['name']}*` : `🚀 *${profile['name']}* just Enrolled *${workshopName}*! 🌱`;
            console.log(message);
            webhook.send(message, (err, header, statusCode, body) => {
              if (err) {
                console.error("Error", err);
              } else {
                console.log("Message sent", statusCode);
              }
            });
          } else {
            console.warn("Slack webhook URL not configured.");
          }
        } catch (error) {
          console.log(error,'enrolled slack error')
        }
        let phonenumber = profile['number'] ?? profile['phonenumber']
        const endpoint = `${WATI_BASE_URL}/api/v1/sendTemplateMessage?whatsappNumber=${phonenumber}`;
        const headers = {
          'Authorization': `Bearer ${WATI_API_TOKEN}`,
          'Content-Type': 'application/json',
        };

        // Every value through watiTemplateValue: a line break in the
        // workshop's enrollwattimessage made WATI refuse the whole message.
        const data = {
          template_name: 'eiflixworkshopv7',
          broadcast_name: 'Workshop Enrolled',
          parameters: [
            { name: 'name', value: watiTemplateValue(profile['name']) },
            { name: 'workshopname', value: watiTemplateValue(workshopName) },
            { name: 'link', value: watiTemplateValue(workshopurl) },
            { name: '1', value: watiTemplateValue(messageText) },
          ]
        };
        // The enrolment email: the template chosen in StarLabs' Settings → Mail
        // template (queueEnrolmentEmail). No template chosen → no email (operator
        // 2026-12-10). The WhatsApp below is sent either way.
        try {
          const mailResult = await queueEnrolmentEmail({
            db: admin.firestore(),
            workshopId: workshopDocId,
            profile,
            profileId: newData.profileid,
            enrolledId: snapshot.id,
            workshopName,
            workshopurl,
          });
          if (mailResult.status === "queued") {
            console.log("workshopenrolledwatti: enrolment email queued", newData.profileid, workshopDocId, mailResult);
          } else if (mailResult.status === "notchosen") {
            console.log("workshopenrolledwatti: no email template chosen — no enrolment email, WhatsApp only", newData.profileid, workshopDocId);
          } else {
            console.warn("workshopenrolledwatti: enrolment email not sent", newData.profileid, workshopDocId, mailResult);
          }
        } catch (emailError) {
          console.error("workshopenrolledwatti: enrolment email failed", newData.profileid, workshopDocId, emailError?.message || emailError);
        }

        // Forward the enrolment to Customer.io. The webhook URL lives in
        // `classify/eiflixcustomerio.api`; when it's missing or blank we skip.
        // Failures are caught so they never block the WATI message below.
        try {
          const customerioSnap = await admin.firestore().collection("classify").doc("eiflixcustomerio").get();
          const customerioUrl = customerioSnap.exists ? customerioSnap.data().api : null;
          if (typeof customerioUrl === "string" && customerioUrl.trim() !== "") {
            // profile_data uses `countrycode`, new_user_data uses `countryCode`.
            const countrycode = String(profile['countrycode'] || profile['countryCode'] || '+91').replace(/\+/g, '').trim();
            await axios.post(customerioUrl.trim(), {
              name: profile['name'] || '',
              email: profile['email'] || '',
              phone: phonenumber ? `+${countrycode}${String(phonenumber).trim()}` : '',
              workshopid: workshopId,
            });
            console.log(`workshopenrolledwatti: customer.io notified for ${snapshot.id}`);
          } else {
            console.log("workshopenrolledwatti: customer.io URL not configured, skipping.");
          }
        } catch (error) {
          console.error("workshopenrolledwatti: customer.io notify failed", error.response?.data || error.message);
        }
        // Delivery hold — no WhatsApp for a profile whose profile_data or
        // new_user_data doc has deliveryonhold === true. (The enrolment email above
        // goes through the email archive, whose sender skips held profiles itself.)
        // Fail CLOSED: if the hold can't be read, the WhatsApp isn't sent.
        let heldIds;
        try {
          heldIds = await commonService.getDeliveryHeldProfileIds();
        } catch (error) {
          console.error("workshopenrolledwatti: could not check delivery hold — WhatsApp not sent", newData.profileid, error.message);
          return;
        }
        if (heldIds.has(String(newData.profileid))) {
          console.log("workshopenrolledwatti: delivery on hold — WhatsApp skipped", newData.profileid);
          return;
        }
        console.log("endpoint", endpoint);
        console.log("data", data);

        const response = await axios.post(endpoint, data, { headers });
        console.log('Message sent successfully:', response.data);
        return response.data;
      } else {
        console.log("Document created but not 'enrolled' status — skipping message.");
      }

    } catch (error) {
      console.error('Error sending WhatsApp message:', error.response?.data || error.message);
      throw error;
    }
  }
);
/**
 * Whether an evergreen workshop sends its daily WhatsApp: live anywhere — Workshop
 * Active, Workshop Active Web or Workshop EiFlix Mobile, any one is enough (operator
 * 2026-12-21) — or in test mode, as before.
 */
function sendsDailyCommunication(workshop) {
  return ['active', 'webactive', 'eiflixmobileactive', 'testmode'].some((key) => workshop?.[key] === true);
}

/** Whether any day of a daily message list (array, or map keyed by day) has a text. */
function hasDailyText(messages) {
  return Object.values(messages ?? {}).some(Boolean);
}

// Reads every participant of every live evergreen workshop, then sends one by one: the
// default 256MiB / 60 s is too small for that.
exports.workshopautocommunicationschedule = onSchedule({schedule : "00 21 * * *", region: "asia-south1", timeZone: "Asia/Kolkata", memory: "1GiB", timeoutSeconds: 540},async (context)=>{
  const stopAt = Date.now() + AUTO_COMMUNICATION_STOP_MS;
  await sendDailyWorkshopCommunication();
  // Settings → Auto communication: runs whatever happened to the daily message above.
  try {
    await sendChallengeAutoCommunication({ stopAt });
  } catch (error) {
    console.error('auto communication: nothing sent', error.message);
  }
})

/** The daily WhatsApp of every live evergreen workshop (evergreenWorkshopMeta.dailyCommunication). */
async function sendDailyWorkshopCommunication() {
  try {
    console.log('started');
    const snapshot = await admin.firestore().collection("workshopconfiguration").where('evergreenWorkshop','==',true).get();
    let activeWorkshops = [];
    for (let i = 0; i < snapshot.docs.length; i++) {
      const doc = snapshot.docs[i];
      const data = doc.data()
      if (sendsDailyCommunication(data)) {
        activeWorkshops.push ({
          id:doc.id,
          ref:doc.ref,
          evergreenMeta:data['evergreenWorkshopMeta'],
          workshopName : data['detailpage']?.['title'],
          ...data
        });
      }
    }
    if (activeWorkshops.length === 0) return null;
    // Ids only: the whole config holds the payment secret (paymentmap.id).
    console.log('workshopautocommunicationschedule: workshops', activeWorkshops.map((workshop) => workshop.ref.id));
    // Delivery hold — no WhatsApp for a profile whose profile_data or new_user_data
    // doc has deliveryonhold === true. Read once per run. Fail CLOSED: if it can't
    // be read, nothing is sent tonight.
    let heldIds;
    try {
      heldIds = await commonService.getDeliveryHeldProfileIds();
    } catch (error) {
      console.error('workshopautocommunicationschedule: could not check delivery hold — nothing sent', error.message);
      return null;
    }
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < activeWorkshops.length; i++) {
      const workshop = activeWorkshops[i];
      const workshopName = workshop.workshopName ?? '';
      const workshopId = workshop.id ?? '';
      const workshopDays = workshop.evergreenMeta?.workshopDays;
      const dailyCommunication = workshop.evergreenMeta?.dailyCommunication;
      const dailyCommunication2 = workshop.evergreenMeta?.dailyCommunication2;
      if (!workshopDays || !hasDailyText(dailyCommunication) || !hasDailyText(dailyCommunication2)) continue;
      const participantSnapshot = await admin.firestore().collection("participant workshop").where('workshopref','==',workshop['ref']).get();
      for (let j = 0; j < participantSnapshot.docs.length; j++) {
        const participantDoc = participantSnapshot.docs[j];
        const participantData = participantDoc.data()
        const created = participantData['created']?.toDate?.();
        if(!created) continue;
        const profileID = participantData['profileid'];
        if (!profileID) continue;
        if (heldIds.has(String(profileID))) {
          console.log('workshopautocommunicationschedule: delivery on hold — skipping', profileID);
          continue;
        }
        // Completion gate — mirror the participant completion page
        // (`_showCompletion`): a participant who has COMPLETED the workshop gets
        // no further daily communication. Two of the page's three signals are
        // checked here — the `workshopcompleted` flag and "all challenges
        // completed" (via the shared `overallChallengeProgress` port); the third,
        // evergreen day-count expiry, is already covered by the
        // `dayNumber < workshopDays` guard below.
        const completionProgress =
          overallChallengeProgress(participantData['challenges']);
        const participantCompleted =
          workshop['workshopcompleted'] === true ||
          (completionProgress.total > 0 &&
            completionProgress.completed >= completionProgress.total);
        if (participantCompleted) {
          console.log(
            'workshopautocommunicationschedule: skipping completed participant',
            participantDoc.id
          );
          continue;
        }
        const now = new Date()
        const diffTime = now - created;
        const dayNumber = Math.floor(diffTime / (1000 * 60 * 60 * 24));
        console.log(dayNumber,'workshopDays calc console ')
        if (dayNumber < workshopDays) {
          // const message = dailyCommunication[dayNumber];
          const message = dailyCommunication[String(dayNumber)];
          const message2 = dailyCommunication2[String(dayNumber)];
          if (!message || !message2) continue;
          console.log(
            "Workshop:", workshop.id,
            "User:", participantDoc.id,
            "Day:", dayNumber
          );
          console.log("Message:", message);
          //redo when needed
          
          // await commonService.saveNotificationRecord({
          //   title: workshopName || "Workshop Update",
          //   message: message || '',
          //   subtitle: message || null,
          //   date: admin.firestore.FieldValue.serverTimestamp(),
          //   landingpage: null,
          //   logged: false,
          //   profileid: [profileID],
          //   sticky: false,
          //   notificationtype: "ahupdate",
          //   notificationimage: null,
          //   metadata: {
          //     workshopId: workshop.id,
          //     day: dayNumber
          //   }
          // });
          // One person's failed send never stops the people after them.
          try {
            // profile_data first, then new_user_data (new users live there).
            const profileData = await getProfileData(profileID);
            const profileName = profileData?.["name"] ?? "";
            await sendWatiWorkshopMessage({ profileID, profileName, workshopName, workshopId, message, message2 });
            sent++;
          } catch (error) {
            failed++;
            console.error('workshopautocommunicationschedule: send failed', workshop.ref.id, participantDoc.id, error.response?.data || error.message);
          }
        }
      }     
    }
    console.log('workshopautocommunicationschedule: finished, sent', sent, 'failed', failed);
  } catch (error) {
    console.error(error,'Error')
  }
}

// ── Auto communication: a reminder per main challenge ─────────────────────
//
// StarLabs' workshop editor, Settings → Auto communication (operator 2026-12-21), saves
// `workshopsettings/{workshop id}.autocommunication`:
//   { enabled, challenges: { <challengeid>: { inprogress: <rule>, notstarted: <rule> } } }
//   rule = { hours, repeat: 'once' | 'nightly', nights,
//            watitemplate, watimessage: { <variable>: <source> },
//            emailtemplate (`email templates` doc id), emailmessage: { <variable>: <source> } }
//   source = { type: 'name' | 'workshopname' | 'workshopurl' } | { type: 'static', value }
//            (the enrolment email's sources, see enrolmentEmailModel).
//
// workshopautocommunicationschedule runs it every night after the daily message, for every
// workshop that is live (sendsDailyCommunication) and not marked completed, evergreen or not.
// A person gets the reminder of the ONE main challenge they are on, never of later ones; zoom
// calls are left out (autoCommunicationState). The hours count:
//  - In progress (at least one activity done): from their last completed activity;
//  - Not started: from the last completed main challenge, or from the enrolment for the first
//    one, but never from before the challenge's own start date.
// Everyone who is already past the hours when it is switched on gets it that night (operator).
//
// What was sent is kept in `workshopautocommunicationlogs/{participant workshop id}_{challengeid}_{status}`,
// counted per channel, so "once" is once and "nightly" ends after `nights`. It is written BEFORE
// the send: a run that starts twice or stops half way never sends the same message twice.

const AUTO_COMMUNICATION_LOGS = "workshopautocommunicationlogs";
const AUTO_COMMUNICATION_LABEL = "Workshop Auto Communication";
const AUTO_COMMUNICATION_SENDS_AT_ONCE = 5;
/** No new send starts this long after the run began (the function is stopped at 540 s); the rest go the next night. */
const AUTO_COMMUNICATION_STOP_MS = 480000;
const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const IST_MS = 5.5 * HOUR_MS;

/** A Firestore Timestamp / Date in ms, or null ('' and missing dates). */
function autoCommunicationMs(value) {
  const date = value && typeof value.toDate === "function" ? value.toDate() : value;
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : null;
}

/** The IST calendar day of [ms], as a number of days. */
const istDay = (ms) => Math.floor((ms + IST_MS) / DAY_MS);

/**
 * When a challenge opens: the day of `startdate` at the time of day of `starttime` (both picked in
 * India, so both read in IST; no time = midnight), as the apps do. null = no start date, always open.
 */
function challengeOpensAt(set) {
  const date = autoCommunicationMs(set && set.startdate);
  if (date === null) {
    return null;
  }
  const time = autoCommunicationMs(set.starttime);
  return istDay(date) * DAY_MS + (time === null ? 0 : (time + IST_MS) % DAY_MS) - IST_MS;
}

/**
 * Whether an evergreen workshop has ended for this person: `workshopDays` whole days since they
 * enrolled, unless their last extension (`extenduntill`, a date) still runs. The apps then show the
 * completion page instead of the challenges, so a reminder would lead nowhere.
 */
function evergreenEndedFor(workshop, participant, nowMs) {
  const days = Number(workshop.evergreenWorkshopMeta && workshop.evergreenWorkshopMeta.workshopDays);
  const created = autoCommunicationMs(participant.created);
  if (workshop.evergreenWorkshop !== true || created === null || !(days > 0) || nowMs - created < days * DAY_MS) {
    return false;
  }
  const extensions = participant.evergreenaccessto && participant.evergreenaccessto.extendworkshop;
  const last = Array.isArray(extensions) && extensions.length ? extensions[extensions.length - 1] : null;
  const until = autoCommunicationMs(last && last.extenduntill);
  return until === null || istDay(nowMs) > istDay(until);
}

/** Whether a set or activity is shown to this person (category based workshops only), as in the apps. */
function shownToParticipant(item, workshop, participant, isSet) {
  if (workshop.categorybased !== true || participant.facilitatorparticipant === true) {
    return true;
  }
  if (item.facilitatoronly === true) {
    return false;
  }
  const category = String(participant.workshopcategory || "").trim();
  if (participant.cohortparticipant === true || !category) {
    return true;
  }
  const categories = Array.isArray(item.workshopcategory) ? item.workshopcategory : [];
  return categories.includes(category) || (!isSet && categories.length === 0);
}

/**
 * The main challenge this person is on: { challengeid, status: 'inprogress' | 'notstarted', since }
 * (`since` = when the hours start, in ms), or null when there is nothing to remind them of: all
 * done, or the next challenge's start date has not come yet. The statuses are the StarLabs
 * dashboard's; its "Ready to Start" is 'notstarted' here, and people who still have an earlier
 * challenge to finish are on that one.
 */
function autoCommunicationState(workshop, participant, nowMs) {
  let doneAt = autoCommunicationMs(participant.created);
  if (doneAt === null) {
    return null;
  }
  const live = Array.isArray(workshop.challenges) ? workshop.challenges : [];
  const sets = Array.isArray(participant.challenges) ? participant.challenges : [];
  const lastTime = (activities) => {
    const times = activities.flatMap((a) => [autoCommunicationMs(a.completed), autoCommunicationMs(a.finished)]);
    return times.reduce((max, t) => (t !== null && (max === null || t > max) ? t : max), null);
  };
  for (const set of sets) {
    if (!set || set.type !== "challenge" || !shownToParticipant(set, workshop, participant, true)) {
      continue;
    }
    const activities = (Array.isArray(set.challenges) ? set.challenges : [])
      .filter((a) => a && typeof a === "object" && shownToParticipant(a, workshop, participant, false));
    if (!activities.length) {
      continue; // nothing in it to start or finish yet
    }
    if (set.status === "completed" || activities.every((a) => a.status === "completed")) {
      doneAt = Math.max(doneAt, autoCommunicationMs(set.completed) ?? lastTime(activities) ?? doneAt);
      continue;
    }
    const opensAt = challengeOpensAt(live.find((c) => c && c.challengeid && c.challengeid === set.challengeid) || set);
    if (opensAt !== null && opensAt > nowMs) {
      return null;
    }
    const reachedAt = Math.max(doneAt, opensAt ?? doneAt);
    const started = activities.some((a) => a.status && a.status !== "notstarted");
    return {
      challengeid: String(set.challengeid || ""),
      status: started ? "inprogress" : "notstarted",
      since: started ? (lastTime(activities) ?? reachedAt) : reachedAt,
    };
  }
  return null;
}

/** The saved rule for a challenge and status: { hours, times, whatsapp, email }, or null when it sends nothing. */
function autoCommunicationRule(config, challengeid, status) {
  const challenge = config && config.challenges && challengeid ? config.challenges[challengeid] : null;
  const rule = challenge && challenge[status];
  if (!rule || typeof rule !== "object" || typeof rule.hours !== "number" || !(rule.hours >= 0)) {
    return null;
  }
  const template = (value) => (typeof value === "string" && value.trim() && !value.includes("/") ? value.trim() : "");
  const whatsapp = template(rule.watitemplate);
  const email = template(rule.emailtemplate);
  if (!whatsapp && !email) {
    return null;
  }
  const nights = Math.floor(Number(rule.nights));
  return {
    hours: rule.hours,
    times: rule.repeat === "nightly" && nights > 1 ? nights : 1,
    whatsapp: whatsapp ? { template: whatsapp, message: rule.watimessage } : null,
    email: email ? { template: email, message: rule.emailmessage } : null,
  };
}

/** Counts one send of [channel] before it happens; false when it was already sent tonight or often enough. */
async function claimAutoCommunication(db, logRef, base, channel, template, times, today) {
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(logRef);
    const sent = (snap.exists && snap.data()[channel]) || {};
    const count = Number(sent.count) || 0;
    if (count >= times || sent.lastday === today) {
      return false;
    }
    transaction.set(logRef, {
      ...base,
      [channel]: { count: count + 1, lastday: today, lastat: admin.firestore.FieldValue.serverTimestamp(), template, status: "sending", error: null },
    }, { merge: true });
    return true;
  });
}

/**
 * Sends one WhatsApp reminder. {status: 'sent' | 'nonumber' | 'failed', error?, again?}: `again`
 * means WATI answered that it did not send it for a reason that can pass (a template not approved
 * yet, no credit), so the next night may try. No answer at all is not tried again: it may have gone.
 */
async function sendAutoCommunicationWhatsApp({ wati, profile, rule, values }) {
  const phone = callPopupWhatsAppNumber(profile);
  if (!phone) {
    return { status: "nonumber" };
  }
  const model = enrolmentEmailModel(rule.message, values);
  const post = () => axios.post(
    `https://live-mt-server.wati.io/${wati.serverid}/api/v1/sendTemplateMessage?whatsappNumber=${phone}`,
    {
      template_name: rule.template,
      broadcast_name: AUTO_COMMUNICATION_LABEL,
      parameters: Object.entries(model).map(([name, value]) => ({ name, value: watiTemplateValue(value) })),
    },
    { headers: { Authorization: `Bearer ${wati.apikey}`, "Content-Type": "application/json" }, timeout: 20000 }
  );
  try {
    let response;
    for (const wait of [3000, 10000, null]) {
      try {
        response = await post();
        break;
      } catch (error) {
        if (wait === null || !error.response || error.response.status !== 429) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, wait)); // WATI: too many at once
      }
    }
    const body = response.data || {};
    if (body.validWhatsAppNumber === false) {
      return { status: "failed", error: "Not a WhatsApp number" };
    }
    if (body.result === false) {
      return { status: "failed", error: String(body.info || body.message || "WATI refused the message").slice(0, 300), again: true };
    }
    return { status: "sent" };
  } catch (error) {
    // Never the error itself: it carries the request, with the WATI key in its headers.
    const answer = error.response ? `WATI answered ${error.response.status}` : `WATI not reached: ${error.code || "no answer"}`;
    return { status: "failed", error: answer, again: !!error.response };
  }
}

/** Queues one email reminder: an `email archive` row like the enrolment email's. Same results as the WhatsApp. */
async function sendAutoCommunicationEmail({ db, templateDoc, profile, profileId, participantId, workshopId, state, rule, values }) {
  const email = String(profile.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: "noemail" };
  }
  if (!callPopupEmailTemplateReady(templateDoc)) {
    return { status: "failed", error: "Email template is not active, approved and validated.", again: true };
  }
  const archiveRef = db.collection("email archive").doc();
  await archiveRef.set({
    docid: archiveRef.id,
    body: templateDoc.htmlbody ?? null,
    broadcastname: AUTO_COMMUNICATION_LABEL,
    createdby: "automated",
    datamodel: enrolmentEmailModel(rule.message, values),
    ...callPopupEmailAttachments(templateDoc),
    date: new Date(),
    emailid: [email],
    emailmap: [{ [email]: profileId }],
    fileUrl: "",
    from: workshopEmailFrom(templateDoc),
    notes: "",
    postmarktemplateid: templateDoc.postmarktemplateid || null,
    profileid: [profileId],
    sent: [],
    status: "send",
    servername: templateDoc.servername || null,
    subject: templateDoc.subject ?? null,
    templatedocid: templateDoc.docid || rule.template,
    templateid: templateDoc.templateid || templateDoc.templatealias || null,
    variableoption: "automated",
    type: "workshopautocommunication",
    metadata: { workshopid: workshopId, participantworkshopid: participantId, challengeid: state.challengeid, challengestatus: state.status },
  });
  return { status: "sent" };
}

/** Profiles by id: profile_data first, then new_user_data for the rest. */
async function autoCommunicationProfiles(db, ids) {
  const found = new Map();
  for (const collection of ["profile_data", "new_user_data"]) {
    const missing = ids.filter((id) => !found.has(id));
    for (let i = 0; i < missing.length; i += 300) {
      const snaps = await db.getAll(...missing.slice(i, i + 300).map((id) => db.collection(collection).doc(id)));
      snaps.filter((snap) => snap.exists).forEach((snap) => found.set(snap.id, snap.data()));
    }
  }
  return found;
}

/** One workshop's reminders for tonight. Returns the counts for the log. */
async function sendWorkshopAutoCommunication({ db, workshopId, workshop, config, wati, heldIds, nowMs, stopAt, emailTemplates }) {
  const counts = { people: 0, due: 0, whatsapp: 0, email: 0, failed: 0, nocontact: 0, left: 0 };
  const workshopRef = db.collection("workshopconfiguration").doc(workshopId);
  const [people, waiting, logs] = await Promise.all([
    db.collection("participant workshop").where("workshopref", "==", workshopRef).get(),
    // Queued for another evergreen workshop, or no category chosen yet: they can't open it.
    db.collection("workshop participant enrolled").where("workshopref", "==", workshopRef).where("status", "==", "enrollednotstarted").get(),
    db.collection(AUTO_COMMUNICATION_LOGS).where("workshopid", "==", workshopId).get(),
  ]);
  counts.people = people.size;
  const waitingIds = new Set(waiting.docs.map((doc) => (doc.data().participantworkshopref || {}).id));
  const sentBefore = new Map(logs.docs.map((doc) => [doc.id, doc.data()]));
  const today = new Date(nowMs + IST_MS).toISOString().slice(0, 10);

  // Someone enrolled twice is on their newest enrolment, and gets one message.
  const enrolledAt = (doc) => autoCommunicationMs(doc.data().created) ?? 0;
  const seen = new Set();
  const due = [];
  for (const doc of [...people.docs].sort((a, b) => enrolledAt(b) - enrolledAt(a))) {
    const participant = doc.data();
    const profileId = String(participant.profileid || "").trim();
    if (!profileId || profileId.includes("/") || seen.has(profileId)) {
      continue;
    }
    seen.add(profileId);
    if (heldIds.has(profileId) || waitingIds.has(doc.id)) {
      continue;
    }
    if (evergreenEndedFor(workshop, participant, nowMs)) {
      continue;
    }
    const state = autoCommunicationState(workshop, participant, nowMs);
    const rule = state && autoCommunicationRule(config, state.challengeid, state.status);
    if (!rule || nowMs - state.since < rule.hours * HOUR_MS) {
      continue;
    }
    const logId = `${doc.id}_${state.challengeid}_${state.status}`;
    const before = sentBefore.get(logId) || {};
    const channels = ["whatsapp", "email"].filter((channel) => rule[channel] &&
      (Number(before[channel] && before[channel].count) || 0) < rule.times && (before[channel] || {}).lastday !== today);
    if (channels.length) {
      due.push({ participantId: doc.id, profileId, state, rule, channels, logId });
    }
  }
  counts.due = due.length;
  if (!due.length) {
    return counts;
  }

  const profiles = await autoCommunicationProfiles(db, [...new Set(due.map((person) => person.profileId))]);
  for (const id of new Set(due.filter((person) => person.channels.includes("email")).map((person) => person.rule.email.template))) {
    if (!emailTemplates.has(id)) {
      const snap = await db.collection("email templates").doc(id).get();
      emailTemplates.set(id, (snap.exists && snap.data()) || null);
    }
  }
  const workshopname = (workshop.detailpage && workshop.detailpage.title) || "";
  const workshopurl = commonService.production
    ? `https://eiflix.com/web/workshop/${workshopId}`
    : `https://eiflix-workshop.web.app/workshop/${workshopId}`;

  const sendOne = async ({ participantId, profileId, state, rule, channels, logId }) => {
    const profile = profiles.get(profileId);
    if (!profile || profile.accountdeleted === true) {
      counts.nocontact++;
      return;
    }
    const logRef = db.collection(AUTO_COMMUNICATION_LOGS).doc(logId);
    const base = { workshopid: workshopId, participantworkshopid: participantId, profileid: profileId, challengeid: state.challengeid, challengestatus: state.status };
    const values = { name: String(profile.name ?? "").trim(), workshopname, workshopurl };
    for (const channel of channels) {
      // One person's failed send never stops the people after them.
      try {
        if (!(await claimAutoCommunication(db, logRef, base, channel, rule[channel].template, rule.times, today))) {
          continue;
        }
        const result = channel === "whatsapp"
          ? await sendAutoCommunicationWhatsApp({ wati, profile, rule: rule.whatsapp, values })
          : await sendAutoCommunicationEmail({ db, templateDoc: emailTemplates.get(rule.email.template), profile, profileId, participantId, workshopId, state, rule: rule.email, values });
        if (result.status === "sent") {
          counts[channel]++;
        } else if (result.status === "failed") {
          counts.failed++;
          console.warn(`auto communication: ${channel} not sent`, workshopId, participantId, result.error);
        } else {
          counts.nocontact++;
        }
        await logRef.set({
          [channel]: {
            status: result.status,
            error: result.error || null,
            ...(result.again ? { count: admin.firestore.FieldValue.increment(-1) } : {}),
          },
        }, { merge: true });
      } catch (error) {
        counts.failed++;
        console.error(`auto communication: ${channel} failed`, workshopId, participantId, error.message);
      }
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: AUTO_COMMUNICATION_SENDS_AT_ONCE }, async () => {
    while (next < due.length && Date.now() < stopAt) {
      await sendOne(due[next++]);
    }
  }));
  counts.left = due.length - next;
  return counts;
}

/** Tonight's challenge reminders for every workshop with Auto communication on. [stopAt]: see AUTO_COMMUNICATION_STOP_MS. */
async function sendChallengeAutoCommunication({ now = new Date(), stopAt = Date.now() + AUTO_COMMUNICATION_STOP_MS } = {}) {
  const db = admin.firestore();
  const settings = await db.collection("workshopsettings").where("autocommunication.enabled", "==", true).get();
  if (!settings.docs.length) {
    return;
  }
  // Delivery hold, as for the daily message. Can't be read → throws → nothing is sent tonight.
  const heldIds = await commonService.getDeliveryHeldProfileIds();
  const watiSnap = await db.collection("classify").doc("eventwati").get();
  const wati = (watiSnap.exists && watiSnap.data()) || {};
  if (!wati.apikey || !wati.serverid) {
    throw new Error("classify/eventwati has no apikey/serverid");
  }
  const emailTemplates = new Map();
  for (const doc of settings.docs) {
    try {
      const snap = await db.collection("workshopconfiguration").doc(doc.id).get();
      const workshop = snap.exists ? snap.data() : null;
      if (!workshop || workshop.workshopcompleted === true || !sendsDailyCommunication(workshop)) {
        console.log("auto communication: workshop not live or completed, nothing sent", doc.id);
        continue;
      }
      const counts = await sendWorkshopAutoCommunication({
        db, workshopId: doc.id, workshop, config: doc.data().autocommunication, wati, heldIds, nowMs: now.getTime(), stopAt, emailTemplates,
      });
      console.log("auto communication: finished", doc.id, JSON.stringify(counts));
    } catch (error) {
      console.error("auto communication: workshop failed", doc.id, error.message);
    }
  }
}
exports.challengeOpensAt = challengeOpensAt;
exports.autoCommunicationState = autoCommunicationState;
exports.sendChallengeAutoCommunication = sendChallengeAutoCommunication;

//schedule eiflix ads auto communication
exports.eiflixadscommunicationschedule = onSchedule({schedule : "00 19 * * *", region: "asia-south1", timeZone: "Asia/Kolkata", timeoutSeconds: 540},async (context)=>{
  try {
    console.log('started');
    const snapshot = await admin.firestore().collection("eiflixhomewidgets").where('widgettype','==','ads').get();
    let eiflisads = [];
    for (let i = 0; i < snapshot.docs.length; i++) {
      const doc = snapshot.docs[i];
      const data = doc.data()
      if (data['show'] == true && data['autonotification'] == true) {
        eiflisads.push ({
          id:doc.id,
          ref:doc.ref,
          ...data
        });
      }
    }
    if (eiflisads.length === 0) return null;
    console.log(eiflisads,'eiflisads console');
    // Ads run on IST calendar days: the startdate's own day is day 1.
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const istDayIndex = (date) => Math.floor((date.getTime() + IST_OFFSET_MS) / (24 * 60 * 60 * 1000));
    const now = new Date();
    // Delivery hold ids, read the first time an ad sends WhatsApp (see below).
    let heldIds = null;
    for (let i = 0; i < eiflisads.length; i++) {
      const ads = eiflisads[i];
      const notifyto = ads['notifyto'] ?? [];
      const selectedjourneys = ads['selectedjourneys'] ?? [];
      const selectedfunnels = ads['selectedfunnels'] ?? [];
      const adsName = ads.title ?? '';
      const adsId = ads.id ?? '';
      const startDate = ads.startdate?.toDate?.();
      const endDate = ads.enddate?.toDate?.();
      if (!startDate || !endDate) {
        console.log('missing startdate/enddate', adsId, adsName);
        continue;
      }
      if (now < startDate) {
        console.log('not started', adsId, adsName, startDate);
        continue;
      }
      if (now > endDate) {
        console.log('ended', adsId, adsName, endDate);
        continue;
      }
      const dayNumber = istDayIndex(now) - istDayIndex(startDate) + 1;
      console.log('running day', dayNumber, adsId, adsName);
      // Each channel is opt-in and reads the day's entry from its own array.
      const enableAppNotification = ads['enableappnotification'] === true;
      const enableWati = ads['enablewati'] === true;
      const appNotificationMap = Array.isArray(ads.appnotificationmap) ? ads.appnotificationmap : [];
      const watiMap = Array.isArray(ads.watimap) ? ads.watimap : [];
      const dayNotification = enableAppNotification ? appNotificationMap[dayNumber - 1] : null;
      const dayWati = enableWati ? watiMap[dayNumber - 1] : null;
      if (!dayNotification && !dayWati) {
        console.log('nothing to send for day', dayNumber, adsId, adsName, 'appnotification:', enableAppNotification, 'wati:', enableWati);
        continue;
      }
      console.log(dayNotification,'dayNotification console');
      console.log(dayWati,'dayWati console');
      const audience = await getEiflixAdsAudience(notifyto, selectedjourneys, selectedfunnels);
      console.log('audience', adsId, adsName, 'participants:', audience.participants.length, 'newusers:', audience.newUsers.length, 'funnelenrolled:', audience.funnelEnrolled.length);
      const profileIds = Array.from(new Set([
        ...[...audience.participants, ...audience.newUsers].map((profile) => profile.profileid ?? profile.id),
        ...audience.funnelEnrolled.map((enrolled) => enrolled.profileid)
      ].filter(Boolean)));
      if (profileIds.length === 0) {
        console.log('no audience for', adsId, adsName, notifyto);
        continue;
      }
      console.log('profileIds count', profileIds.length, adsId, adsName);
      if (dayNotification) {
        await commonService.saveNotificationRecord({
          title: adsName || "EiFlix Ads",
          message: dayNotification.message || '',
          subtitle: dayNotification.subtitle || null,
          date: admin.firestore.FieldValue.serverTimestamp(),
          landingpage: dayNotification.landingPage ?? null,
          logged: dayNotification.logged === true,
          profileid: profileIds,
          sticky: dayNotification.sticky === true,
          notificationtype: "ahupdate",
          notificationimage: null,
          metadata: {
            adsId: adsId,
            day: dayNumber
          }
        });
      }
      if (dayWati) {
        // Delivery hold — no WhatsApp for a profile whose profile_data or
        // new_user_data doc has deliveryonhold === true. Fail CLOSED: if the hold
        // can't be read, this ad's WhatsApp isn't sent (the app notification above
        // is unaffected; notifyMobileApp applies the hold to pushes itself).
        if (!heldIds) {
          try {
            heldIds = await commonService.getDeliveryHeldProfileIds();
          } catch (error) {
            console.error('could not check delivery hold — wati not sent', adsId, adsName, error.message);
          }
        }
        if (heldIds) {
          const watiProfileIds = profileIds.filter((profileId) => !heldIds.has(String(profileId)));
          if (watiProfileIds.length < profileIds.length) {
            console.log('delivery on hold — wati skipped for', profileIds.length - watiProfileIds.length, 'profiles', adsId, adsName);
          }
          if (watiProfileIds.length > 0) {
            const contacts = await resolveEiflixAdsContacts(audience, watiProfileIds);
            const result = await sendEiflixAdsWatiMessages({ dayWati, profileIds: watiProfileIds, contacts });
            console.log('wati result', adsId, adsName, 'template', dayWati.templateName, 'sent:', result.sent, 'failed:', result.failed);
          }
        }
      }
    }
  } catch (error) {
    console.error(error,'Error')
  }
})

// `content analytics`.totaltimespend is in seconds (the players add their timer tick: 2, 3 or 15 s).
const NEW_USER_AI_CALL_MIN_SECONDS = 2 * 60 * 60;
const NEW_USER_AI_CALL_FIELDS = [['Name', 'name'], ['Email', 'email'], ['Phone', 'phone']];

//schedule new user AI call — every 3 hours between 11 AM and 9 PM IST: 11 AM, 2 PM, 5 PM, 8 PM
// New users (new_user_data, movedtoexist not true, not deleted/blocked/disabled, not already in classify/newuseraicall.triggeredprofiles)
// whose content analytics totaltimespend adds up to more than 2 hours are posted to the EiFlix hot-leads
// Slack channel (the one eiflixtouchpointslack posts to), then added to triggeredprofiles so they're
// never posted twice. Users under 2 hours aren't added, so they're checked again on the next run.
exports.newuseraicall = onSchedule({schedule : "00 11,14,17,20 * * *", region: "asia-south1", timeZone: "Asia/Kolkata", timeoutSeconds: 540},async (context)=>{
  try {
    console.log('newuseraicall started');
    const db = admin.firestore();
    const triggeredRef = db.collection('classify').doc('newuseraicall');
    const triggeredSnap = await triggeredRef.get();
    const triggered = new Set(triggeredSnap.exists ? (triggeredSnap.data().triggeredprofiles || []) : []);

    // Not `where('movedtoexist', '!=', true)`: Firestore leaves out documents that don't have the field,
    // and most of the users we want don't have it. So read the collection and filter here.
    // Deleted, blocked and not-enabled accounts are skipped too (same rule as isNotifiableNewUser in communication.js).
    const usersSnap = await db.collection('new_user_data')
      .select('name', 'email', 'phonenumber', 'countryCode', 'movedtoexist', 'accountdeleted', 'block', 'enable').get();
    const candidates = usersSnap.docs.filter((doc) => doc.get('movedtoexist') !== true &&
      doc.get('accountdeleted') !== true &&
      doc.get('block') !== true &&
      doc.get('enable') === true &&
      !triggered.has(doc.id));
    console.log('newuseraicall candidates', candidates.length, 'of', usersSnap.size, 'new users');

    const qualified = [];
    for (const batch of commonService.chunkArray(candidates, 20)) {
      const totals = await Promise.all(batch.map((doc) =>
        db.collection('content analytics').where('profileid', '==', doc.id).select('totaltimespend').get()
          .then((snap) => snap.docs.reduce((sum, d) => sum + (Number(d.get('totaltimespend')) || 0), 0))
          .catch((error) => {
            // Skip this profile for this run only; it's checked again next run.
            console.error('newuseraicall content analytics read failed', doc.id, error.message);
            return 0;
          })));
      batch.forEach((doc, i) => {
        if (totals[i] > NEW_USER_AI_CALL_MIN_SECONDS) qualified.push(doc);
      });
    }
    console.log('newuseraicall over 2 hours', qualified.length);
    if (!qualified.length) return;

    const hookDoc = commonService.production === true ? 'eiflixhotleads' : 'slackDevTest';
    const hookSnap = await db.collection('slack webhookurls').doc(hookDoc).get();
    const hook = hookSnap.exists ? hookSnap.data() : {};
    if (!hook.webhookurl) {
      console.error('newuseraicall: no Slack webhook set up', hookDoc);
      return;
    }

    const people = qualified.map((doc) => {
      const phonenumber = String(doc.get('phonenumber') ?? '').trim();
      const countrycode = String(doc.get('countryCode') || '+91').replace(/\+/g, '').trim();
      return { name: doc.get('name'), email: doc.get('email'), phone: phonenumber ? `+${countrycode}${phonenumber}` : '' };
    });
    const messages = eiflixTouchpointSlackMessages(people, 'New users for AI call', 'Watched more than 2 hours', NEW_USER_AI_CALL_FIELDS);
    const chunks = commonService.chunkArray(qualified, TOUCHPOINT_PEOPLE_PER_MESSAGE);
    // Record each message's profiles only after Slack accepts it: if a post fails, the rest stay
    // out of triggeredprofiles and go out on the next run.
    for (let i = 0; i < messages.length; i++) {
      await axios.post(hook.webhookurl, messages[i]);
      await triggeredRef.set({ triggeredprofiles: FieldValue.arrayUnion(...chunks[i].map((doc) => doc.id)) }, { merge: true });
    }
    console.log('newuseraicall sent', qualified.length, 'profiles to', hookDoc);
  } catch (error) {
    console.error('newuseraicall failed', error?.response?.data || error?.message || error);
  }
})

async function resolveEiflixAdsContacts(audience, profileIds) {
  const CHUNK = 30;
  const contacts = new Map();
  const remember = (profileId, data) => {
    if (!profileId || !data || contacts.has(profileId)) return;
    const phone = data['phonenumber'];
    if (!phone) return;
    const rawCode = data['countrycode'] || data['countryCode'] || '+91';
    const countrycode = String(rawCode).replace(/\+/g, '').trim();
    contacts.set(profileId, {
      whatsappNumber: `${countrycode}${String(phone).trim()}`,
      data: data
    });
  };
  const known = [...audience.participants, ...audience.newUsers];
  for (let i = 0; i < known.length; i++) remember(known[i].profileid ?? known[i].id, known[i]);

  const missing = profileIds.filter((profileId) => !contacts.has(profileId));
  for (let s = 0; s < missing.length; s += CHUNK) {
    const chunk = missing.slice(s, s + CHUNK);
    const [metadataSnap, newUserSnap] = await Promise.all([
      admin.firestore().collection('participant metadata')
        .where(admin.firestore.FieldPath.documentId(), 'in', chunk).get(),
      admin.firestore().collection('new_user_data')
        .where(admin.firestore.FieldPath.documentId(), 'in', chunk).get()
    ]);
    metadataSnap.docs.forEach((doc) => remember(doc.id, doc.data()));
    newUserSnap.docs.forEach((doc) => remember(doc.id, doc.data()));
  }
  return contacts;
}

async function sendEiflixAdsWatiMessages({ dayWati, profileIds, contacts }) {
  var apikey = null;
  var serverid = null;

  await admin.firestore().collection("classify").doc("eventwati").get().then((wati) => {
    if (wati.exists) {
      const watiData = wati.data();
      apikey = watiData['apikey'];
      serverid = watiData['serverid'];
    }
  });

  const templateName = dayWati.templateName;
  if (!apikey || !serverid || !templateName) {
    console.log('wati not configured', 'apikey:', !!apikey, 'serverid:', !!serverid, 'template:', templateName);
    return { sent: 0, failed: profileIds.length };
  }

  const headers = {
    'Authorization': `Bearer ${apikey}`,
    'Content-Type': 'application/json',
  };
  const variables = Array.isArray(dayWati.variables) ? dayWati.variables : [];
  const alreadySent = new Set();
  let sent = 0;
  let failed = 0;

  for (let p = 0; p < profileIds.length; p++) {
    const profileId = profileIds[p];
    const contact = contacts.get(profileId);
    if (!contact || alreadySent.has(contact.whatsappNumber)) {
      if (!contact) {
        console.log('no phone number for profile', profileId);
        failed++;
      }
      continue;
    }
    alreadySent.add(contact.whatsappNumber);

    const parameters = variables.map((variable) => ({
      name: variable.name,
      value: String((variable.type === 'metadata'
        ? contact.data[variable.value]
        : variable.value) ?? '')
    }));

    const endpoint = `https://live-mt-server.wati.io/${serverid}/api/v1/sendTemplateMessage?whatsappNumber=${contact.whatsappNumber}`;
    const data = {
      template_name: templateName,
      broadcast_name: 'EiflixAds',
      parameters: parameters
    };

    try {
      const response = await axios.post(endpoint, data, { headers });
      if (response.data?.result === false) {
        console.log('wati rejected', contact.whatsappNumber, JSON.stringify(response.data));
        failed++;
      } else {
        sent++;
      }
    } catch (error) {
      console.error('wati send failed', contact.whatsappNumber, error.response?.data || error.message);
      failed++;
    }
  }

  return { sent, failed };
}

async function getEiflixAdsAudience(notifyto, selectedjourneys, selectedfunnels) {
  const DISJUNCTION_LIMIT = 30;
  const options = Array.isArray(notifyto) ? notifyto : [];
  const result = { participants: [], newUsers: [], funnelEnrolled: [] };
  if (options.length === 0) return result;

  const statusFilters = [];
  if (options.includes('active participants')) statusFilters.push(Filter.where('customerstatus', '==', 'active'));
  if (options.includes('non active participants')) statusFilters.push(Filter.where('customerstatus', '==', 'non active'));

  // `activejourney` is stored as the journey doc id (string) — accept ids or refs.
  const journeyIds = options.includes('journey')
    ? (Array.isArray(selectedjourneys) ? selectedjourneys : [])
        .map((journey) => (typeof journey === 'string' ? journey : journey?.id))
        .filter(Boolean)
    : [];

  const journeyFilters = [];
  const chunkSize = Math.max(1, DISJUNCTION_LIMIT - statusFilters.length);
  for (let s = 0; s < journeyIds.length; s += chunkSize) {
    journeyFilters.push(Filter.where('activejourney', 'in', journeyIds.slice(s, s + chunkSize)));
  }

  // First group carries the statuses + first journey chunk (the usual single-query case).
  const filterGroups = [];
  if (journeyFilters.length > 0) {
    filterGroups.push([...statusFilters, journeyFilters[0]]);
    for (let g = 1; g < journeyFilters.length; g++) filterGroups.push([journeyFilters[g]]);
  } else if (statusFilters.length > 0) {
    filterGroups.push(statusFilters);
  }

  const participantsById = new Map();
  for (let g = 0; g < filterGroups.length; g++) {
    const group = filterGroups[g];
    const filter = group.length === 1 ? group[0] : Filter.or(...group);
    const snap = await admin.firestore().collection('participant metadata').where(filter).get();
    for (let d = 0; d < snap.docs.length; d++) {
      const participantDoc = snap.docs[d];
      participantsById.set(participantDoc.id, {
        id: participantDoc.id,
        ref: participantDoc.ref,
        ...participantDoc.data()
      });
    }
  }
  result.participants = Array.from(participantsById.values());

  if (options.includes('new users')) {
    const newUserSnap = await admin.firestore().collection('new_user_data').get();
    result.newUsers = newUserSnap.docs.map((newUserDoc) => ({
      id: newUserDoc.id,
      ref: newUserDoc.ref,
      ...newUserDoc.data()
    }));
  }

  if (options.includes('funnel only')) {
    const funnelRefs = (Array.isArray(selectedfunnels) ? selectedfunnels : [])
      .map((funnel) => (typeof funnel === 'string'
        ? admin.firestore().collection(WS_WORKSHOP_COLLECTION).doc(funnel)
        : funnel))
      .filter(Boolean);
    for (let s = 0; s < funnelRefs.length; s += DISJUNCTION_LIMIT) {
      const enrolledSnap = await admin.firestore().collection(WS_ENROLLED_COLLECTION)
        .where('workshopref', 'in', funnelRefs.slice(s, s + DISJUNCTION_LIMIT)).get();
      for (let d = 0; d < enrolledSnap.docs.length; d++) {
        const enrolledDoc = enrolledSnap.docs[d];
        result.funnelEnrolled.push({
          id: enrolledDoc.id,
          ref: enrolledDoc.ref,
          ...enrolledDoc.data()
        });
      }
    }
  }

  return result;
}


function requireAuth(request) {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError("unauthenticated", "Sign-in is required.");
  }
  return request.auth.uid;
}

function requireString(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpsError("invalid-argument", `Missing "${field}".`);
  }
  return value.trim();
}

// /**
//  * Reads `series/{seriesId}` and validates it is a paid item with a price.
//  */
// async function loadPaidSeries(seriesId) {
//   const db = getFirestore();
//   const snap = await db.doc(`series/${seriesId}`).get();
//   if (!snap.exists) {
//     throw new HttpsError("not-found", "Series not found.");
//   }
//   const data = snap.data() || {};
//   const type = String(data.type || "").trim().toLowerCase();
//   if (type !== "paid") {
//     throw new HttpsError(
//       "failed-precondition",
//       "Series is not a paid item."
//     );
//   }
//   const price = Number(data.price);
//   if (!Number.isFinite(price) || price <= 0) {
//     throw new HttpsError(
//       "failed-precondition",
//       "Series has no valid price."
//     );
//   }
//   return {
//     ref: snap.ref,
//     name: String(data.seriesName || ""),
//     price,
//   };
// }

// // ── createRazorpayOrder ───────────────────────────────────────────────────

// exports.createRazorpayOrder = onCall(
//   {
//     secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET],
//     region: "us-central1",
//   },
//   async (request) => {
//     requireAuth(request);
//     const data = request.data || {};
//     const profileId = requireString(data.profileid, "profileid");
//     const seriesId = requireString(data.seriesId, "seriesId");

//     const series = await loadPaidSeries(seriesId);

//     const razorpay = new Razorpay({
//       key_id: RAZORPAY_KEY_ID.value(),
//       key_secret: RAZORPAY_KEY_SECRET.value(),
//     });

//     // Razorpay expects amounts in the smallest currency unit (paise for INR).
//     const amount = Math.round(series.price * 100);

//     let order;
//     try {
//       order = await razorpay.orders.create({
//         amount,
//         currency: "INR",
//         // Receipt must be <= 40 chars per Razorpay rules.
//         receipt: `eiflix_${profileId.slice(0, 14)}_${seriesId.slice(0, 14)}`,
//         notes: {
//           profileid: profileId,
//           seriesId,
//           seriesName: series.name,
//         },
//       });
//     } catch (error) {
//       console.error("Razorpay order creation failed:", error);
//       throw new HttpsError("internal", "Could not create order.");
//     }

//     return {
//       orderId: order.id,
//       amount,
//       currency: "INR",
//       seriesName: series.name,
//       price: series.price,
//     };
//   }
// );

// // ── verifyRazorpayPayment ─────────────────────────────────────────────────

// exports.verifyRazorpayPayment = onCall(
//   {
//     secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET],
//     region: "us-central1",
//   },
//   async (request) => {
//     const firebaseUid = requireAuth(request);
//     const data = request.data || {};
//     const paymentDocId = requireString(data.paymentDocId, "paymentDocId");
//     const profileId = requireString(data.profileid, "profileid");
//     const orderId = requireString(data.orderId, "orderId");
//     const paymentId = requireString(data.paymentId, "paymentId");
//     const signature = requireString(data.signature, "signature");

//     const db = getFirestore();
//     const docRef = db.doc(`eiflixpayment/${paymentDocId}`);

//     // Ownership check — the doc must already exist (client created it as
//     // pending) and must belong to the calling user.
//     const snap = await docRef.get();
//     if (!snap.exists) {
//       throw new HttpsError("not-found", "Payment record not found.");
//     }
//     const existing = snap.data() || {};
//     if (existing.firebaseuid !== firebaseUid) {
//       throw new HttpsError(
//         "permission-denied",
//         "You do not own this payment record."
//       );
//     }
//     if (existing.profileid !== profileId) {
//       throw new HttpsError(
//         "permission-denied",
//         "profileid mismatch."
//       );
//     }

//     // Recompute the signature server-side using the secret key.
//     const expected = crypto
//       .createHmac("sha256", RAZORPAY_KEY_SECRET.value())
//       .update(`${orderId}|${paymentId}`)
//       .digest("hex");

//     const isValid =
//       expected.length === signature.length &&
//       crypto.timingSafeEqual(
//         Buffer.from(expected, "hex"),
//         Buffer.from(signature, "hex")
//       );

//     if (!isValid) {
//       await docRef.set(
//         {
//           payment: {
//             status: "failed",
//             orderId,
//             paymentId,
//             signature,
//           },
//         },
//         { merge: true }
//       );
//       throw new HttpsError(
//         "invalid-argument",
//         "Payment signature mismatch."
//       );
//     }

//     // Verified — update the same document with success state.
//     await docRef.set(
//       {
//         payment: {
//           status: "success",
//           orderId,
//           paymentId,
//           signature,
//           paidAt: FieldValue.serverTimestamp(),
//         },
//       },
//       { merge: true }
//     );

//     return { verified: true };
//   }
// );

// ── Workshop Razorpay payment + paid enrollment ───────────────────────────
//
// The web Workshop (V2) Buy flow. Two callables, both self-contained (auth +
// validation inlined — a gen-2 bundling quirk once dropped sibling top-level
// helpers from a deployed handler, see authorizeTvDevice; payment code must be
// bullet-proof against that).
//
// The Razorpay key id + secret live per-workshop on
// `workshopconfiguration.paymentmap` ({ amount, api: keyId, id: keySecret }) so
// each workshop can bill through its own merchant account. The secret is read
// ONLY here, server-side — the web client receives just the public key id and a
// server-created order id. `createWorkshopPaymentOrder` mints the order;
// `verifyWorkshopPayment` re-verifies the checkout signature + payment entity,
// logs the payment to `workshoppaymentlog`, and enrolls the buyer (twin of the
// client enroll writes) with `enrollmentmode: 'payment'` + `workshoppaymentlogref`
// on both enrollment documents.

const WS_WORKSHOP_COLLECTION = "workshopconfiguration";
const WS_SECRET_COLLECTION = "workshopsecrets";
const WS_PAYMENT_LOG_COLLECTION = "workshoppaymentlog";
const WS_ORDER_COLLECTION = "workshoporder";
const WS_PARTICIPANT_WORKSHOP_COLLECTION = "participant workshop";
const WS_ENROLLED_COLLECTION = "workshop participant enrolled";
const WS_STATUS_ENROLLED = "enrolled";
const WS_STATUS_ENROLLED_NOT_STARTED = "enrollednotstarted";

/**
 * Reads and validates a workshop's payment configuration. Throws HttpsError
 * when payment is disabled or amount/keys are missing.
 *
 * The `amount` and the (public) key id come from `workshopconfiguration
 * .paymentmap` ({ amount, api: keyId }). The key SECRET is read from the
 * locked `workshopsecrets/{workshopId}` doc — client reads are denied by
 * Firestore rules and the Admin SDK (here) bypasses them, so the secret is
 * never exposed on the client-readable workshop doc. It falls back to the
 * legacy `paymentmap.id` only until every workshop is migrated.
 * @returns {Promise<{workshopData: object, workshopRef: FirebaseFirestore.DocumentReference, amount: number, keyId: string, keySecret: string}>}
 */
async function loadWorkshopPaymentConfig(db, workshopId) {
  const snap = await db.collection(WS_WORKSHOP_COLLECTION).doc(workshopId).get();
  if (!snap.exists) {
    throw new HttpsError("not-found", "Workshop not found.");
  }
  const data = snap.data() || {};
  if (data.payment !== true) {
    throw new HttpsError(
      "failed-precondition",
      "Payment is not enabled for this workshop."
    );
  }
  const paymentMap = (data.paymentmap && typeof data.paymentmap === "object")
    ? data.paymentmap
    : {};
  const amount = Number(paymentMap.amount);
  const keyId = String(paymentMap.api || "").trim();

  // Key secret from the locked secrets collection (preferred), else the legacy
  // in-doc field during migration.
  let keySecret = "";
  const secretSnap =
    await db.collection(WS_SECRET_COLLECTION).doc(workshopId).get();
    // await db.collection(WS_SECRET_COLLECTION).doc('XSPpA2JWhCDik508cdQC').get();
  if (secretSnap.exists) {
    keySecret = String(secretSnap.get("keySecret") || "").trim();
  }
  if (!keySecret) {
    const legacy = String(paymentMap.id || "").trim();
    if (legacy) {
      console.warn(
        `loadWorkshopPaymentConfig: workshop ${workshopId} still uses the ` +
          `legacy paymentmap.id secret — migrate it to ` +
          `${WS_SECRET_COLLECTION}/${workshopId}.keySecret and remove it from ` +
          `paymentmap.`
      );
      keySecret = legacy;
    }
  }

  if (!Number.isFinite(amount) || amount <= 0 || !keyId || !keySecret) {
    throw new HttpsError(
      "failed-precondition",
      "Payment is not configured correctly for this workshop."
    );
  }
  return { workshopData: data, workshopRef: snap.ref, amount, keyId, keySecret };
}

/**
 * Resolves the buyer's real contact details for the payment log — phone,
 * country code and email — from the app's own collections, because Razorpay's
 * `contact`/`email` are often test values or empty. A regular user's data
 * lives in `participant metadata`; a new user's in `new_user_data` (checked as
 * a fallback). Both keyed by `profileId`:
 *   - `participant metadata`→ `phonenumber` / `countrycode` / `email`
 *   - `new_user_data`       → `phonenumber` / `countryCode` / `email`
 * Never throws — returns nulls on any miss/error.
 * @returns {Promise<{email: (string|null), phonenumber: (string|null), countrycode: (string|null)}>}
 */
async function resolveWorkshopUserContact(db, profileId) {
  const empty = { email: null, phonenumber: null, countrycode: null, name: null };
  if (!profileId) {
    return empty;
  }
  const str = (v) => (v == null || v === "" ? null : String(v));
  try {
    const pm = await db.collection("participant metadata").doc(profileId).get();
    if (pm.exists) {
      const d = pm.data() || {};
      return {
        email: str(d.email),
        phonenumber: str(d.phonenumber),
        countrycode: str(d.countrycode),
        name: str(d.name),
      };
    }
    const nu = await db.collection("new_user_data").doc(profileId).get();
    if (nu.exists) {
      const d = nu.data() || {};
      return {
        email: str(d.email),
        phonenumber: str(d.phonenumber),
        countrycode: str(d.countryCode), // capital C in new_user_data
        name: str(d.name),
      };
    }
  } catch (error) {
    console.warn(
      `resolveWorkshopUserContact failed for ${profileId}: ${error.message}`
    );
  }
  return empty;
}

/**
 * Creates a Razorpay order for a workshop purchase and persists it (bound to
 * the workshop + profile + authenticated uid) so `verifyWorkshopPayment` can
 * redeem it exactly once for exactly that profile.
 * Input:  { workshopId, profileId }
 * Output: { orderId, keyId, amount (paise), currency }
 */
exports.createWorkshopPaymentOrder = onCall(
  { region: "us-central1" },
  async (request) => {
    // Self-contained auth + validation (see the header note).
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign-in is required.");
    }
    const uid = request.auth.uid;
    const data = request.data || {};
    const workshopId = String(data.workshopId || "").trim();
    const profileId = String(data.profileId || "").trim();
    if (!workshopId) {
      throw new HttpsError("invalid-argument", 'Missing "workshopId".');
    }
    if (!profileId) {
      throw new HttpsError("invalid-argument", 'Missing "profileId".');
    }

    const db = getFirestore();
    const { workshopRef, amount, keyId, keySecret } =
      await loadWorkshopPaymentConfig(db, workshopId);
    // Razorpay expects the smallest currency unit (paise for INR).
    const amountPaise = Math.round(amount * 100);

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    let order;
    try {
      order = await razorpay.orders.create({
        amount: amountPaise,
        currency: "INR",
        // Auto-capture so funds move on payment (verify also captures any
        // stray `authorized` payment defensively).
        payment_capture: 1,
        // Receipt must be <= 40 chars per Razorpay rules.
        receipt: `ws_${workshopId}_${Date.now()}`.slice(0, 40),
        notes: { workshopId, profileId, uid },
      });
    } catch (error) {
      console.error("createWorkshopPaymentOrder: order create failed", error);
      throw new HttpsError("internal", "Could not create the payment order.");
    }

    // Persist the order bound to (workshop, profile, uid). verify requires this
    // record and consumes it once, so a single payment cannot be replayed onto
    // another profile and only the uid that created the order can redeem it.
    await db.collection(WS_ORDER_COLLECTION).doc(order.id).set({
      orderid: order.id,
      workshopid: workshopId,
      workshopref: workshopRef,
      profileid: profileId,
      uid,
      amount: amountPaise,
      currency: order.currency || "INR",
      consumed: false,
      created: FieldValue.serverTimestamp(),
    });

    console.log(
      `createWorkshopPaymentOrder: order ${order.id} for workshop ` +
        `${workshopId} profile ${profileId} amount ${amountPaise}`
    );
    return {
      orderId: order.id,
      keyId,
      amount: amountPaise,
      currency: order.currency || "INR",
    };
  }
);

/**
 * Fetches the Razorpay payment entity, captures it if it is still merely
 * `authorized`, and asserts it belongs to `orderId` and matches `amountPaise`.
 * The single source of truth for "did the money actually move" — used by the
 * client verify, the reconcile callable and the scheduled sweep so all three
 * agree on when a payment is settle-able.
 * @returns {Promise<object>} the captured Razorpay payment entity
 */
async function fetchCaptureAndValidatePayment(
  razorpay,
  { paymentId, orderId, amountPaise }
) {
  let payment = await razorpay.payments.fetch(paymentId);
  if (payment.order_id !== orderId) {
    throw new HttpsError(
      "permission-denied",
      "Payment does not match the order."
    );
  }
  if (Number(payment.amount) !== Number(amountPaise)) {
    throw new HttpsError("permission-denied", "Payment amount mismatch.");
  }
  if (payment.status === "authorized") {
    payment = await razorpay.payments.capture(
      paymentId,
      Number(amountPaise),
      payment.currency || "INR"
    );
  }
  if (payment.status !== "captured") {
    throw new HttpsError(
      "failed-precondition",
      `Payment is not captured (status: ${payment.status}).`
    );
  }
  return payment;
}

/**
 * Server port of the client's `isEvergreenExpired`: whole days elapsed since
 * enrollment (`floor((now - createdAt)/day)`) has reached the evergreen
 * `workshopDays` window. `false` for a missing date or a ≤0 duration.
 */
function isEvergreenExpiredServer(createdAt, workshopDays) {
  if (!createdAt || !Number.isFinite(workshopDays) || workshopDays <= 0) {
    return false;
  }
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const dayNumber = Math.floor((Date.now() - createdAt.getTime()) / MS_PER_DAY);
  return dayNumber >= workshopDays;
}

/**
 * Server port of the client's `workshopOverallProgress`. Counts completed vs
 * total progress-countable activities across a participant's `challenges`.
 * Mirrors the client EXACTLY: only `type === "challenge"` challenges count
 * (zoomcalls excluded); a challenge's activities live under its nested
 * `challenges` key; `note` activities are excluded; an activity is complete
 * when `status === "completed"`.
 * @returns {{completed: number, total: number}}
 */
function overallChallengeProgress(rawChallenges) {
  let completed = 0;
  let total = 0;
  const challenges = Array.isArray(rawChallenges) ? rawChallenges : [];
  for (const ch of challenges) {
    if (!ch || typeof ch !== "object" || ch.type !== "challenge") {
      continue; // excludes zoomcall (and any non-challenge type)
    }
    const activities = Array.isArray(ch.challenges) ? ch.challenges : [];
    for (const a of activities) {
      if (!a || typeof a !== "object" || a.type === "note") {
        continue; // notes are informational, excluded from progress
      }
      total++;
      if (a.status === "completed") {
        completed++;
      }
    }
  }
  return { completed, total };
}

/**
 * Server port of the client's `activeEvergreenBlocker` decision, reduced to the
 * boolean the recovery paths need: does [profileId] already have an active,
 * NOT-yet-completed evergreen workshop (other than [excludeWorkshopId])? When
 * `true`, a newly-settled evergreen enrollment must be QUEUED (`waiting`) rather
 * than started immediately, preserving the "one evergreen at a time" invariant.
 *
 * A workshop counts as completed (i.e. NOT a blocker) when any of the three
 * signals the participant screen uses is true: the config `workshopcompleted`
 * flag, evergreen day-count expiry, or all challenges done. Same three signals,
 * same order as the client.
 *
 * Fails OPEN to match the client's enroll/queue decision: on any read error it
 * returns `false` (enroll active) so a paid buyer is never wrongly blocked.
 */
async function evergreenWaitingRequired(db, { profileId, excludeWorkshopId }) {
  try {
    // Single-field query (no composite index needed); filter the rest here.
    const snap = await db
      .collection(WS_ENROLLED_COLLECTION)
      .where("profileid", "==", profileId)
      .get();
    for (const doc of snap.docs) {
      const d = doc.data() || {};
      if (d.status !== WS_STATUS_ENROLLED || d.evergreenWorkshop !== true) {
        continue; // only active evergreen enrollments can block
      }
      const workshopRef = d.workshopref;
      if (!workshopRef || typeof workshopRef.id !== "string") {
        continue;
      }
      if (workshopRef.id === excludeWorkshopId) {
        continue; // never let the workshop being settled block itself
      }
      const participantRef = d.participantworkshopref;
      if (!participantRef || typeof participantRef.get !== "function") {
        continue;
      }
      const [pSnap, wsSnap] = await Promise.all([
        participantRef.get(),
        workshopRef.get(),
      ]);
      const pData = pSnap.data();
      if (!pData) {
        continue;
      }
      const wsData = wsSnap.data() || {};
      const created =
        pData.created && pData.created.toDate ? pData.created.toDate() : null;
      const meta =
        wsData.evergreenWorkshopMeta &&
        typeof wsData.evergreenWorkshopMeta === "object"
          ? wsData.evergreenWorkshopMeta
          : {};
      const workshopDays = Number(meta.workshopDays);
      const progress = overallChallengeProgress(pData.challenges);
      const completed =
        wsData.workshopcompleted === true ||
        isEvergreenExpiredServer(created, workshopDays) ||
        (progress.total > 0 && progress.completed >= progress.total);
      if (!completed) {
        return true; // an active, unfinished evergreen workshop → must wait
      }
    }
    return false;
  } catch (error) {
    console.warn(
      `evergreenWaitingRequired: failing open for profile ${profileId}: ` +
        `${error.message}`
    );
    return false;
  }
}

/**
 * Resolves the `waiting` flag for a recovered enrollment: `true` only for an
 * evergreen workshop whose buyer already has another active, unfinished
 * evergreen workshop. Non-evergreen workshops never wait. Centralised so the
 * reconcile callable and the sweep decide identically.
 */
async function resolveRecoveryWaiting(db, workshopData, workshopId, profileId) {
  if (workshopData.evergreenWorkshop !== true) {
    return false;
  }
  return evergreenWaitingRequired(db, {
    profileId,
    excludeWorkshopId: workshopId,
  });
}

/**
 * Idempotently settles a captured Razorpay workshop payment: writes the
 * `workshoppaymentlog` entry (keyed by `paymentId`), enrolls the profile
 * (server-side twin of the client enroll writes) and consumes the
 * `workshoporder`. Everything commits in ONE transaction, so it is safe to call
 * repeatedly and from every recovery source — the client verify, the reconcile
 * callable, the scheduled sweep and the webhook. The idempotency guards are: an
 * existing-enrollment check (status-agnostic), the `consumed` order, and the
 * paymentId-keyed log (merge). A payment can therefore be settled at most once
 * no matter how many sources race on it, so a charged buyer is enrolled exactly
 * once and never double-charged/double-enrolled.
 *
 * The caller MUST have already: loaded + bound-checked the order to
 * (workshop, profile, uid), fetched the Razorpay `payment` entity, and
 * confirmed via {@link fetchCaptureAndValidatePayment} that it is `captured`
 * and matches the order + amount.
 *
 * @returns {Promise<{participantWorkshopId: (string|null), paymentLogId: string, alreadyEnrolled: boolean}>}
 */
async function settleWorkshopPayment(
  db,
  {
    workshopData,
    workshopRef,
    orderRef,
    profileId,
    uid,
    orderId,
    paymentId,
    payment,
    device = {},
    waiting = false,
    source = "verify",
  }
) {
  // Resolve the buyer's real contact for the log (Razorpay's contact/email are
  // often test values or empty). Read outside the transaction.
  const contact = await resolveWorkshopUserContact(db, profileId);

  const logRef = db.collection(WS_PAYMENT_LOG_COLLECTION).doc(paymentId);
  const evergreen = workshopData.evergreenWorkshop === true;
  const categoryBased = workshopData.categorybased === true;
  const detail = (workshopData.detailpage &&
    typeof workshopData.detailpage === "object")
    ? workshopData.detailpage
    : {};
  const challenges = Array.isArray(workshopData.challenges)
    ? workshopData.challenges
    : [];
  const enrolledQuery = db
    .collection(WS_ENROLLED_COLLECTION)
    .where("profileid", "==", profileId)
    .where("workshopref", "==", workshopRef)
    .limit(1);

  const outcome = await db.runTransaction(async (tx) => {
    // READS first (Firestore transaction rule).
    const freshOrder = (await tx.get(orderRef)).data() || {};
    const existing = await tx.get(enrolledQuery);
    // First time this paymentId is logged → the payment is being credited now.
    // Retries/reconciles of an already-settled payment see the log and skip the
    // Slack notification below.
    const newlyCredited = !(await tx.get(logRef)).exists;

    let participantRef = null;
    let enrolledRef = null;
    let alreadyEnrolled;
    if (!existing.empty) {
      // Already enrolled (a prior payment retry, or a referral enrollment).
      enrolledRef = existing.docs[0].ref;
      participantRef = existing.docs[0].get("participantworkshopref") || null;
      alreadyEnrolled = true;
    } else if (freshOrder.consumed && freshOrder.participantworkshopref) {
      // This order already produced an enrollment.
      participantRef = freshOrder.participantworkshopref;
      enrolledRef = freshOrder.workshopparticipantenrolledref || null;
      alreadyEnrolled = true;
    } else {
      participantRef = db.collection(WS_PARTICIPANT_WORKSHOP_COLLECTION).doc();
      enrolledRef = db.collection(WS_ENROLLED_COLLECTION).doc();
      alreadyEnrolled = false;
    }

    // WRITES. The log is keyed by paymentId (merge) so it is never duplicated.
    tx.set(
      logRef,
      {
        docid: logRef.id,
        profileid: profileId,
        workshopref: workshopRef,
        uid,
        orderid: orderId,
        paymentid: paymentId,
        signatureverified: true,
        amount: payment.amount, // Razorpay's canonical value, in paise
        amountRupees: payment.amount / 100, // human-readable (₹) companion
        currency: payment.currency,
        status: payment.status,
        method: payment.method || null,
        // Buyer contact resolved from our own profile collections; the raw
        // Razorpay contact/email remain inside the `payment` entity below.
        email: contact.email || payment.email || null,
        phonenumber: contact.phonenumber,
        countrycode: contact.countrycode,
        payment, // the complete Razorpay payment entity
        device, // client-collected device details (user agent, screen, …)
        settledsource: source, // verify | reconcile | sweep | webhook
        participantworkshopref: participantRef,
        workshopparticipantenrolledref: enrolledRef,
        datetime: FieldValue.serverTimestamp(),
        createdatiso: new Date().toISOString(),
      },
      { merge: true }
    );

    if (!alreadyEnrolled) {
      // Server-side twin of the client enroll writes. Payment is the gate —
      // the registration window is NOT re-checked (the buyer paid) and a
      // missing `challenges` array falls back to [] rather than failing. When
      // `waiting` (evergreen one-at-a-time queue), both docs are written
      // `enrollednotstarted` with a `waitingstartedat` timestamp.
      const notStarted = waiting || categoryBased;
      const waitingAt = waiting ? FieldValue.serverTimestamp() : null;
      tx.set(participantRef, {
        docref: participantRef,
        profileid: profileId,
        workshopref: workshopRef,
        challenges,
        detailpage: detail,
        created: FieldValue.serverTimestamp(),
        evergreenWorkshop: evergreen,
        enrollmentmode: "payment",
        platform_name: "Eiflixweb",
        workshoppaymentlogref: logRef,
        workshopparticipantenrolledRef: enrolledRef,
        ...(waiting ? { waitingstartedat: waitingAt } : {}),
      });
      tx.set(enrolledRef, {
        profileid: profileId,
        workshopref: workshopRef,
        participantworkshopref: participantRef,
        enrollmentdate: FieldValue.serverTimestamp(),
        status: notStarted
          ? WS_STATUS_ENROLLED_NOT_STARTED
          : WS_STATUS_ENROLLED,
        workshopStartedAt: FieldValue.serverTimestamp(),
        evergreenWorkshop: evergreen,
        enrollmentmode: "payment",
        platform_name: "Eiflixweb",
        workshoppaymentlogref: logRef,
        ...(waiting ? { waitingstartedat: waitingAt } : {}),
      });
    }

    // Consume the order (idempotent) with the resolved enrollment refs.
    tx.set(
      orderRef,
      {
        consumed: true,
        consumedat: FieldValue.serverTimestamp(),
        paymentid: paymentId,
        settledsource: source,
        participantworkshopref: participantRef,
        workshopparticipantenrolledref: enrolledRef,
      },
      { merge: true }
    );

    return {
      participantWorkshopId: participantRef ? participantRef.id : null,
      alreadyEnrolled,
      newlyCredited,
    };
  });

  // Notify the workshop-logs Slack channel once, only when this payment was
  // just credited (never on idempotent retries). Awaited so it finishes inside
  // the invocation — Cloud Run freezes background work after the response, which
  // was surfacing as "Exception from a finished function". A Slack failure is
  // caught here and never breaks settlement.
  if (outcome.newlyCredited) {
    try {
      const url = commonService.production
        // ? await commonService.getWebhookUrl("slackeiflixrefferals")
        ? await commonService.getWebhookUrl("slackWorkshopsubscribersactivity")
        : await commonService.getWebhookUrl("slackDevTest");
      if (url) {
        const webhook = new commonService.IncomingWebhook(url);
        const workshopTitle = detail.title || "Workshop";
        const buyer = contact.email || contact.phonenumber || profileId;
        const buyername = contact.name;
        const buyermail = contact.email;
        const buyerphone = contact.phonenumber;
        const amountText = payment && payment.amount != null
          ? `₹${payment.amount / 100}`
          : "payment";
        const message =
          `💰 *Payment credited* — *${buyername}* - *${buyermail}* - *${buyerphone}* paid *${amountText}* for ` +
          `*${workshopTitle}* 🎉`;
        await webhook.send(message);
        console.log(`settleWorkshopPayment: slack notified for ${paymentId}`);
      } else {
        console.warn("settleWorkshopPayment: slack webhook URL not configured.");
      }
    } catch (error) {
      console.error("settleWorkshopPayment: slack notify failed", error);
    }
  }

  // Forward the buyer to Customer.io, only on a fresh credit. The destination
  // URL lives in `classify/eiflixwebapp.customerio`; when that field is missing
  // or blank we skip silently. Failures are caught and never break settlement.
  if (outcome.newlyCredited) {
    try {
      const classifySnap = await db
        .collection("classify")
        .doc("eiflixwebapp")
        .get();
      const customerioUrl = classifySnap.exists
        ? classifySnap.data().customerio
        : null;
      if (typeof customerioUrl === "string" && customerioUrl.trim() !== "") {
        await axios.post(customerioUrl.trim(), {
          email: contact.email,
          phonenumber: contact.phonenumber,
          workshopid: workshopRef.id,
          name: contact.name,
        });
        console.log(`settleWorkshopPayment: customer.io notified for ${paymentId}`);
      } else {
        console.log("settleWorkshopPayment: customer.io URL not configured, skipping.");
      }
    } catch (error) {
      console.error("settleWorkshopPayment: customer.io notify failed", error);
    }
  }

  return {
    participantWorkshopId: outcome.participantWorkshopId,
    paymentLogId: logRef.id,
    alreadyEnrolled: outcome.alreadyEnrolled,
  };
}

/**
 * Verifies a completed Razorpay checkout, logs it to `workshoppaymentlog`, and
 * enrolls the profile in the workshop (server-side twin of the client enroll
 * flow) with `enrollmentmode: 'payment'` + `workshoppaymentlogref` on both the
 * `participant workshop` and `workshop participant enrolled` documents.
 *
 * Input:  { workshopId, profileId, orderId, paymentId, signature, device }
 * Output: { participantWorkshopId, paymentLogId, alreadyEnrolled }
 */
exports.verifyWorkshopPayment = onCall(
  { region: "us-central1" },
  async (request) => {
    // Self-contained auth + validation (see the header note).
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign-in is required.");
    }
    const uid = request.auth.uid;
    const data = request.data || {};
    const workshopId = String(data.workshopId || "").trim();
    const profileId = String(data.profileId || "").trim();
    const orderId = String(data.orderId || "").trim();
    const paymentId = String(data.paymentId || "").trim();
    const signature = String(data.signature || "").trim();
    const device = (data.device && typeof data.device === "object")
      ? data.device
      : {};
    // Evergreen "one at a time" queue: the client computes whether this
    // (evergreen) workshop must wait behind an active one.
    const waiting = data.waiting === true;
    if (!workshopId || !profileId || !orderId || !paymentId || !signature) {
      throw new HttpsError(
        "invalid-argument",
        "Missing payment verification fields."
      );
    }

    const db = getFirestore();
    const { workshopData, workshopRef, keyId, keySecret } =
      await loadWorkshopPaymentConfig(db, workshopId);

    // 1. Load the persisted order and require it was minted for THIS workshop,
    //    profile and authenticated uid — so a single paid order can only be
    //    redeemed once, for the profile it was created for, by its creator.
    const orderRef = db.collection(WS_ORDER_COLLECTION).doc(orderId);
    const orderSnap = await orderRef.get();
    if (!orderSnap.exists) {
      throw new HttpsError("permission-denied", "Unknown payment order.");
    }
    const orderData = orderSnap.data() || {};
    if (
      orderData.workshopid !== workshopId ||
      orderData.profileid !== profileId ||
      orderData.uid !== uid
    ) {
      console.warn(
        `verifyWorkshopPayment: order binding mismatch for order ${orderId}`
      );
      throw new HttpsError(
        "permission-denied",
        "Payment order does not match this request."
      );
    }
    const amountPaise = Number(orderData.amount);

    // 2. Verify the checkout signature: HMAC-SHA256("orderId|paymentId").
    const expected = crypto
      .createHmac("sha256", keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    const expectedBuf = Buffer.from(expected, "utf8");
    const actualBuf = Buffer.from(signature, "utf8");
    const signatureValid =
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);
    if (!signatureValid) {
      console.warn(
        `verifyWorkshopPayment: signature mismatch for order ${orderId} ` +
          `workshop ${workshopId} profile ${profileId}`
      );
      throw new HttpsError("permission-denied", "Payment verification failed.");
    }

    // 3. Cross-check + capture the payment entity via the Razorpay API so funds
    //    actually move before enrolling (shared with reconcile/sweep).
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    let payment;
    try {
      payment = await fetchCaptureAndValidatePayment(razorpay, {
        paymentId,
        orderId,
        amountPaise,
      });
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error;
      }
      console.error("verifyWorkshopPayment: payment fetch/capture failed", error);
      throw new HttpsError("internal", "Could not verify the payment.");
    }

    // 4. Log the payment + enroll the profile ATOMICALLY (shared, idempotent).
    const settlement = await settleWorkshopPayment(db, {
      workshopData,
      workshopRef,
      orderRef,
      profileId,
      uid,
      orderId,
      paymentId,
      payment,
      device,
      waiting,
      source: "verify",
    });

    console.log(
      `verifyWorkshopPayment: ${settlement.alreadyEnrolled ? "existing" : "new"} ` +
        `enrollment ${settlement.participantWorkshopId} (log ` +
        `${settlement.paymentLogId}) for workshop ${workshopId} profile ` +
        `${profileId}`
    );
    return {
      participantWorkshopId: settlement.participantWorkshopId,
      paymentLogId: settlement.paymentLogId,
      alreadyEnrolled: settlement.alreadyEnrolled,
      waiting: settlement.alreadyEnrolled ? false : waiting,
    };
  }
);

/**
 * RECOVERY PATH — settles a charged-but-not-settled workshop payment.
 *
 * Fixes the "internet dropped right after Razorpay captured the money"
 * failure: the browser never reached `verifyWorkshopPayment`, so the
 * `workshoporder` is stuck `consumed:false`, there is no `workshoppaymentlog`,
 * and the buyer is charged but not enrolled (the UI would otherwise ask them to
 * pay AGAIN). The client calls this before offering "Buy" again; it asks
 * Razorpay — the source of truth — whether any order this (uid, profile) minted
 * for this workshop already has a captured payment, and if so settles it
 * through the same idempotent {@link settleWorkshopPayment} used by verify.
 *
 * No client signature is needed: trust comes from the authenticated uid, the
 * order binding (uid + profile + workshop, set at order-creation), and reading
 * the payment's captured state straight from Razorpay.
 *
 * Input:  { workshopId, profileId }
 * Output: { recovered, participantWorkshopId, paymentLogId, alreadyEnrolled,
 *           waiting }
 */
exports.reconcileWorkshopPayment = onCall(
  { region: "us-central1" },
  async (request) => {
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign-in is required.");
    }
    const uid = request.auth.uid;
    const data = request.data || {};
    const workshopId = String(data.workshopId || "").trim();
    const profileId = String(data.profileId || "").trim();
    if (!workshopId || !profileId) {
      throw new HttpsError(
        "invalid-argument",
        "Missing workshopId/profileId."
      );
    }

    const db = getFirestore();
    const { workshopData, workshopRef, keyId, keySecret } =
      await loadWorkshopPaymentConfig(db, workshopId);
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });

    // The buyer's unconsumed orders. Single-field `uid` equality needs no
    // composite index; the rest is filtered in memory (a user has very few).
    const ordersSnap = await db
      .collection(WS_ORDER_COLLECTION)
      .where("uid", "==", uid)
      .get();

    const candidates = ordersSnap.docs.filter((d) => {
      const o = d.data() || {};
      return (
        o.consumed !== true &&
        o.workshopid === workshopId &&
        o.profileid === profileId
      );
    });

    for (const orderDoc of candidates) {
      const orderData = orderDoc.data() || {};
      const orderId = orderData.orderid || orderDoc.id;
      const amountPaise = Number(orderData.amount);
      const reconciled =
        await reconcileOrderPayment(razorpay, orderId, amountPaise);
      if (reconciled.status !== "settleable") {
        continue; // never paid, or a transient lookup error — try the next one
      }
      const payment = reconciled.payment;
      // Preserve the evergreen "one at a time" queue: if the buyer already has
      // another active evergreen workshop, this recovered enrollment must wait
      // (exactly the decision the client makes at buy time).
      const waiting =
        await resolveRecoveryWaiting(db, workshopData, workshopId, profileId);
      const settlement = await settleWorkshopPayment(db, {
        workshopData,
        workshopRef,
        orderRef: orderDoc.ref,
        profileId,
        uid,
        orderId,
        paymentId: payment.id,
        payment,
        device: { recovered: "reconcile" },
        waiting,
        source: "reconcile",
      });
      console.log(
        `reconcileWorkshopPayment: recovered order ${orderId} → ` +
          `enrollment ${settlement.participantWorkshopId} (log ` +
          `${settlement.paymentLogId}) for workshop ${workshopId} profile ` +
          `${profileId}`
      );
      return {
        recovered: true,
        participantWorkshopId: settlement.participantWorkshopId,
        paymentLogId: settlement.paymentLogId,
        alreadyEnrolled: settlement.alreadyEnrolled,
        // A brand-new recovered enrollment reflects the queue decision; an
        // already-existing one keeps whatever state it already had.
        waiting: settlement.alreadyEnrolled ? false : waiting,
      };
    }

    return {
      recovered: false,
      participantWorkshopId: null,
      paymentLogId: null,
      alreadyEnrolled: false,
      waiting: false,
    };
  }
);

/**
 * Reconciles ONE order against Razorpay and classifies it, never throwing so
 * the reconcile loop and the sweep can branch on the result:
 *   - `{ status: "settleable", payment }` — a captured (or now-captured)
 *     payment matching the order + amount is ready to settle;
 *   - `{ status: "none" }` — the fetch succeeded but the order has no
 *     settle-able payment (unpaid, or only failed payments). Authoritative:
 *     safe to treat as "never paid";
 *   - `{ status: "error" }` — the Razorpay lookup itself failed (transient);
 *     the order state is UNKNOWN, so callers must retry later, never close it.
 */
async function reconcileOrderPayment(razorpay, orderId, amountPaise) {
  let items;
  try {
    const resp = await razorpay.orders.fetchPayments(orderId);
    items = (resp && resp.items) || [];
  } catch (error) {
    console.warn(
      `reconcileOrderPayment: fetchPayments failed for ${orderId}: ` +
        `${error.message}`
    );
    return { status: "error" };
  }
  const candidate =
    items.find((p) => p.status === "captured") ||
    items.find((p) => p.status === "authorized");
  if (!candidate) {
    return { status: "none" };
  }
  try {
    const payment = await fetchCaptureAndValidatePayment(razorpay, {
      paymentId: candidate.id,
      orderId,
      amountPaise,
    });
    return { status: "settleable", payment };
  } catch (error) {
    console.warn(
      `reconcileOrderPayment: ${candidate.id} not settle-able for ` +
        `${orderId}: ${error.message}`
    );
    return { status: "none" };
  }
}

/**
 * SAFETY NET — settles charged-but-orphaned workshop orders in one pass.
 *
 * Reconciles `workshoporder` docs left `consumed:false` against Razorpay: any
 * order that turns out to have a captured payment is settled through the same
 * idempotent {@link settleWorkshopPayment}. This recovers every buyer whose
 * browser died after payment — even those who never return to the app — without
 * any Razorpay dashboard/webhook configuration.
 *
 * NOT its own scheduled function: it is a plain async routine invoked from the
 * existing every-5-minutes `appointmentremainder` schedule (see
 * `components/appointment.js`) so we do not spin up a second scheduler. Guards:
 * orders younger than 2 minutes are skipped (let the client's own verify win
 * first); orders confirmed unpaid past 3 days are finalised (abandoned
 * checkouts). Never throws — it logs and returns a small summary so the caller
 * can run it fire-and-forget.
 *
 * @returns {Promise<{recovered: number, closed: number, skipped: number, failed: number, scanned: number}>}
 */
exports.runWorkshopPaymentReconcile = async () => {
  const db = getFirestore();
  const MIN_AGE_MS = 2 * 60 * 1000; // give the client verify a head start
  const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // ignore abandoned checkouts
  const now = Date.now();

  const snap = await db
    .collection(WS_ORDER_COLLECTION)
    .where("consumed", "==", false)
    .limit(300)
    .get();
  if (snap.empty) {
    console.log("runWorkshopPaymentReconcile: nothing to reconcile");
    return { recovered: 0, closed: 0, skipped: 0, failed: 0, scanned: 0 };
  }

    // Cache one Razorpay client + workshop config per workshop across the run.
    const configCache = {};
    let recovered = 0;
    let skipped = 0;
    let closed = 0;
    let failed = 0;

    for (const orderDoc of snap.docs) {
      const o = orderDoc.data() || {};
      const created = o.created && o.created.toDate ? o.created.toDate() : null;
      const ageMs = created ? now - created.getTime() : null;
      // Too new: let the client's own verify win first.
      if (ageMs != null && ageMs < MIN_AGE_MS) {
        skipped++;
        continue;
      }
      const workshopId = o.workshopid;
      const profileId = o.profileid;
      const uid = o.uid;
      if (!workshopId || !profileId || !uid) {
        skipped++;
        continue;
      }
      try {
        let cfg = configCache[workshopId];
        if (cfg === undefined) {
          try {
            const loaded = await loadWorkshopPaymentConfig(db, workshopId);
            cfg = {
              workshopData: loaded.workshopData,
              workshopRef: loaded.workshopRef,
              razorpay: new Razorpay({
                key_id: loaded.keyId,
                key_secret: loaded.keySecret,
              }),
            };
          } catch (error) {
            console.warn(
              `runWorkshopPaymentReconcile: config load failed for workshop ` +
                `${workshopId}: ${error.message}`
            );
            cfg = null; // remember the failure so we don't retry it this run
          }
          configCache[workshopId] = cfg;
        }
        if (!cfg) {
          skipped++;
          continue;
        }
        const orderId = o.orderid || orderDoc.id;
        const amountPaise = Number(o.amount);
        const reconciled =
          await reconcileOrderPayment(cfg.razorpay, orderId, amountPaise);

        if (reconciled.status === "error") {
          // Razorpay lookup failed — order state unknown; retry next run.
          skipped++;
          continue;
        }
        if (reconciled.status === "none") {
          // Authoritatively unpaid. Once it is older than the max age it will
          // never be paid (an abandoned checkout), so finalise it — this keeps
          // the `consumed == false` working set bounded so real orphans are
          // never crowded out of the limited sweep. Younger ones are left to
          // retry (a capture could still land).
          if (ageMs != null && ageMs > MAX_AGE_MS) {
            await orderDoc.ref.set(
              {
                consumed: true,
                abandoned: true,
                abandonedat: FieldValue.serverTimestamp(),
                settledsource: "expired-unpaid",
              },
              { merge: true }
            );
            closed++;
          } else {
            skipped++;
          }
          continue;
        }

        // status === "settleable"
        const payment = reconciled.payment;
        // Same evergreen queue decision as the client/reconcile path.
        const waiting = await resolveRecoveryWaiting(
          db,
          cfg.workshopData,
          workshopId,
          profileId
        );
        await settleWorkshopPayment(db, {
          workshopData: cfg.workshopData,
          workshopRef: cfg.workshopRef,
          orderRef: orderDoc.ref,
          profileId,
          uid,
          orderId,
          paymentId: payment.id,
          payment,
          device: { recovered: "sweep" },
          waiting,
          source: "sweep",
        });
        recovered++;
        console.log(
          `runWorkshopPaymentReconcile: recovered order ${orderId} for ` +
            `workshop ${workshopId} profile ${profileId}`
        );
      } catch (error) {
        failed++;
        console.error(
          `runWorkshopPaymentReconcile: order ${orderDoc.id} failed: ` +
            `${error.message}`
        );
      }
    }

    console.log(
      `runWorkshopPaymentReconcile: done — ${recovered} recovered, ` +
        `${closed} closed, ${skipped} skipped, ${failed} failed of ` +
        `${snap.size}`
    );
    return { recovered, closed, skipped, failed, scanned: snap.size };
};

exports.authorizeTvDevice = onCall(
  {
    region: "us-central1",
  },
  async (request) => {
    // SELF-CONTAINED: do NOT call the module-level `requireAuth` /
    // `requireString` helpers from here. A previous deploy of this
    // function ReferenceError'd on `requireAuth` even though it was
    // visible at module scope in the source — Cloud Functions' gen-2
    // function-target wrapper appears to bundle this handler without
    // pulling in sibling top-level declarations. Inlining the auth
    // and validation logic makes the function bullet-proof against
    // whatever bundling quirk caused that.
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign-in is required.");
    }
    const uid = request.auth.uid;

    const rawCode = (request.data && request.data.code) || "";
    const code = String(rawCode).toUpperCase().trim();
    if (!code || code.length !== 6) {
      throw new HttpsError(
        "invalid-argument",
        "A 6-character pairing code is required."
      );
    }

    const db = getFirestore();
    const docRef = db.collection("pendingAuth").doc(code);

    // ── Diagnostic logging ────────────────────────────────────────────────
    // The Firestore Console shows pendingAuth/{code} present, yet this
    // function keeps reporting snap.exists === false. The four most likely
    // causes are: (a) the project has a non-default Firestore database and
    // we are reading from the wrong one, (b) the TV writes a doc ID that
    // looks identical to the eye but has hidden whitespace/Unicode chars,
    // (c) the function is bound to a different Firebase project than the
    // Console we are inspecting, (d) eventual-consistency lag (rare for a
    // strongly-consistent doc.get). These log lines let us tell them apart.
    // Nothing sensitive — pairing codes are not bearer credentials.
    const dbId =
      (db && db._settings && db._settings.databaseId) || "(default)";
    const projectId =
      process.env.GCLOUD_PROJECT ||
      process.env.GCP_PROJECT ||
      "(unknown)";
    console.log(
      `authorizeTvDevice: rawCode=${JSON.stringify(rawCode)} ` +
        `normalisedCode=${JSON.stringify(code)} ` +
        `codeBytesHex=${Buffer.from(code).toString("hex")} ` +
        `docPath="${docRef.path}" databaseId="${dbId}" projectId="${projectId}"`
    );

    const snap = await docRef.get();
    console.log(`authorizeTvDevice: snap.exists=${snap.exists} for code=${code}`);
    if (!snap.exists) {
      // Dump every doc ID currently in pendingAuth so we can compare
      // against the code the TV displayed. If our normalised code is
      // 4929FC but the collection contains a doc named " 4929FC" (with a
      // leading space) or "4929fc" (lowercase) the mismatch will be
      // visible immediately.
      try {
        const existing = await db.collection("pendingAuth").listDocuments();
        const ids = existing.map((d) => d.id);
        const idsHex = existing.map((d) =>
          `${d.id}=${Buffer.from(d.id).toString("hex")}`
        );
        console.warn(
          `authorizeTvDevice: not-found. pendingAuth has ${ids.length} ` +
            `doc(s): ${JSON.stringify(ids)} hex=${JSON.stringify(idsHex)}`
        );
      } catch (listError) {
        console.warn(
          `authorizeTvDevice: listDocuments failed: ${listError.message}`
        );
      }
      throw new HttpsError(
        "not-found",
        "This pairing code is not valid. Generate a new one on the TV."
      );
    }

    const expiresAt = snap.get("expiresAt");
    if (!expiresAt || expiresAt.toMillis() < Date.now()) {
      throw new HttpsError(
        "deadline-exceeded",
        "This code has expired. Generate a new one on the TV."
      );
    }

    const existingUid = snap.get("uid");
    if (existingUid) {
      throw new HttpsError(
        "already-exists",
        "This code has already been used."
      );
    }

    let customToken;
    try {
      customToken = await getAuth().createCustomToken(uid);
    } catch (error) {
      // Do not surface SDK internals to the client — log server-side and
      // return a generic error. The token itself is never logged.
      console.error("authorizeTvDevice: createCustomToken failed:", error);
      throw new HttpsError(
        "internal",
        "Could not authorize the TV. Please try again."
      );
    }

    await docRef.set(
      {
        uid,
        customToken,
        authorizedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    return { ok: true };
  }
);

// Discover-page activity → Slack. The apps write one doc per Discover visit
// (create = "entered", debounced merges append to `events`). Every new index
// in `events` becomes its own Slack message. When `leftat` first appears the
// person left: how long they stayed, from `durationseconds` (time on screen,
// saved by the website since 2026-12-17; a visit without it, e.g. from an older
// app, sends no "left" message). Merges that only bump lastactiveat /
// durationseconds send nothing. Every message carries the email and phone,
// because different people's messages mix in the channel.
// Wording approved 2026-12-17.
const DISCOVER_SECTION_NAMES = {
  orientation: "Orientation",
  scienceinaction: "The Science In Action",
  ahexperience: "The A&H Experience",
  eit: "Understand EIT",
  livearena: "Live From The Arena",
  prodigies: "Antano & Prodigies",
};

exports.discoverpagelog = onDocumentWritten("discoverpagelogs/{docid}",async (snapshot)=>{
  let oldData = snapshot.data.before.data();
  let newData = snapshot.data.after.data();

  try {
    if (!newData) return null; // doc deleted — nothing to report

    // Slack reads & < > as its own code.
    const text = (v) => String(v ?? "").trim()
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    // A bold label, opening `url` when there is one.
    const bold = (label, url) => /^https?:\/\//i.test(url || "")
      ? `*<${text(url).replace(/\|/g, "%7C")}|${text(label)}>*`
      : `*${text(label)}*`;
    const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

    const guest = newData.usertype === "guest";
    const name = `*${text((guest && newData.realname) || newData.name) || "Unknown"}*${guest ? " (Guest)" : ""}`;
    const contact = `📧 ${text(newData.email) || "-"}  |  📞 ${text(newData.phonenumber) || "-"}`;

    const messages = [];

    // Doc created → the user just entered /discover.
    if (!oldData) {
      const os = newData.os || "";
      const type = newData.devicetype || "";
      const apple = /^(iOS|iPadOS)$/.test(os);
      const device = type === "desktop"
        ? `${text(os === "macOS" ? "Mac" : os)} computer`.trim()
        : type === "tablet"
          ? (apple ? "iPad" : `${text(os)} tablet`.trim())
          : type === "mobile"
            ? (apple ? "iPhone" : `${text(os)} phone`.trim())
            : "";
      const where = [
        newData.platform === "eiflixapp" ? "EiFlix app" : "Website",
        device,
        newData.browser === "Other" ? "" : text(newData.browser),
      ].filter(Boolean).join(", ");
      let from = "";
      try {
        from = guest ? new URL(newData.completeurl).searchParams.get("from") || "" : "";
      } catch { /* no link to read */ }
      messages.push([
        `🟢 ${name} entered the Discover page`,
        contact,
        `${type === "desktop" ? "💻" : "📱"} ${where}`,
        ...(from ? [`🔗 Came from: ${bold(from)}`] : []),
      ].join("\n"));
    }

    // Every index newly appended to `events` gets its own message. The app
    // always rewrites the full array, so new entries are exactly the tail.
    const oldEvents = Array.isArray(oldData?.events) ? oldData.events : [];
    const newEvents = Array.isArray(newData.events) ? newData.events : [];
    for (let i = oldEvents.length; i < newEvents.length; i++) {
      const event = newEvents[i] || {};
      if (event.type === "buttonclick") {
        const button = String(event.button || "");
        // The share card's own buttons: "Share WhatsApp" → "Share on WhatsApp".
        // Their link is the share text itself, so it is left out.
        const share = /^Share( (WhatsApp|Telegram|Email|Copy Link))?$/.exec(button);
        const label = { WhatsApp: "Share on WhatsApp", Telegram: "Share on Telegram", Email: "Share by Email", "Copy Link": "Copy link" };
        messages.push([
          share
            ? `📤 ${name} clicked ${bold(label[share[2]] || "Share")}`
            : `👆 ${name} clicked ${bold(button || "a button", event.link)}`,
          contact,
        ].join("\n"));
      } else if (event.type === "videoplay") {
        const section = DISCOVER_SECTION_NAMES[event.section] || event.section || "";
        // No video name: the section's name carries the link instead.
        messages.push((event.videoname
          ? [
            `▶️ ${name} played ${bold(event.videoname, event.videourl)}`,
            ...(section ? [`🎬 Section: ${text(section)}`] : []),
            contact,
          ]
          : [
            section
              ? `▶️ ${name} played a video in ${bold(section, event.videourl)}`
              : `▶️ ${name} played ${bold("a video", event.videourl)}`,
            contact,
          ]).join("\n"));
      }
    }

    // Left: `leftat` is new in this write, so a later write can't repeat it.
    const seconds = newData.durationseconds;
    if (newData.leftat && !oldData?.leftat && Number.isFinite(seconds)) {
      const total = Math.max(1, Math.round(seconds));
      const duration = [
        [Math.floor(total / 3600), "hr"],
        [Math.floor((total % 3600) / 60), "min"],
        [total % 60, "sec"],
      ]
        .filter(([amount]) => amount > 0)
        .map(([amount, unit]) => `${amount} ${unit}`)
        .join(" ");
      const clicks = newEvents.filter((e) => e?.type === "buttonclick").length;
      const plays = newEvents.filter((e) => e?.type === "videoplay").length;
      const did = [
        ...(clicks ? [count(clicks, "button click", "button clicks")] : []),
        ...(plays ? [count(plays, "video played", "videos played")] : []),
      ].join(", ");
      messages.push([
        `🔴 ${name} left the Discover page`,
        `⏱️ Stayed: *${duration}*`,
        `📋 ${did || "No clicks, no videos played"}`,
        contact,
      ].join("\n"));
    }

    if (messages.length === 0) return null; // only a time was saved

    const url = commonService.production
      ? await commonService.getWebhookUrl("eiflixuseractivity")
      : await commonService.getWebhookUrl("slackDevTest");

    const webhook = new commonService.IncomingWebhook(url);

    // One at a time keeps their order; no previews under the links.
    for (const message of messages) {
      await webhook.send({ text: message, unfurl_links: false, unfurl_media: false });
    }
    return null;
  } catch (error){
    console.error('Error discoverpagelog', error.response?.data || error.message);
    throw error;
  }
})

// ── TV login (phone approval, RFC 8628 device-flow shape) ─────────────────
//
// "Sign in with your phone" for the Android TV app (com.eiflix.tv). The TV
// asks for a code (`createTvLoginRequest`, no Firebase user) and shows it; the
// viewer's already-signed-in phone approves it (`approveTvLogin`, Firebase
// Auth required); the TV learns of the approval in real time from a snapshot
// listener on its OWN request document tvLoginRequests/{requestId}
// (2026-09-21 pass 5 — there is no status mirror any more) and then calls
// `redeemTvLogin` ONCE (no Firebase user) with its device secret and receives
// a custom token minted for the APPROVER's uid — `approvedUid` is always
// `request.auth.uid`, never client input. The TV has NO polling path and NO
// silent fallback (owner rule, 2026-09-21): when the listener cannot attach
// (rule not deployed, any Firestore error) the TV shows the failure on screen
// and the phone path stops for that screen — email/password sign-in stays.
// `intervalSeconds` is still returned because it is the unchanged RFC 8628
// wire shape; the TV does not use it. Nothing here reuses `pendingAuth` /
// `authorizeTvDevice`. A fourth callable, `createTvCastGrant`, lets the
// signed-in phone hand its identity to the TV over Google Cast instead of a
// code (the kind "castgrant" document below) — the redemption is the same
// `redeemTvLogin`.
//
// SELF-CONTAINED handlers: the gen-2 bundling quirk described in
// authorizeTvDevice dropped a module-level *function* from a deployed
// handler, so every helper (sha256hex, base64url, code normalise/format,
// sanitising) is a closure inside each handler and deliberately duplicated.
// Module-level CONSTANTS are fine (WS_ORDER_COLLECTION works the same way).
//
// TWO COLLECTIONS, that's it (owner decision, 2026-09-21 pass 5): everything
// about login lives in tvLoginRequests, the app-open log in tvuserlogs. The
// former tvLoginStatus (status mirror) and tvLoginApprovers (per-uid lockout
// docs) collections are REMOVED — nothing here reads, writes or deletes them,
// and the TV no longer knows their names.
//
// tvLoginRequests/{autoId} (Firestore auto ids) holds documents of two kinds,
// told apart by `kind`:
//
// kind "request" — one per code issued (its auto id is returned to the TV as
// `requestId`; the TV listens to this very document while SIGNED OUT):
//   kind          "request"
//   secretHash    string     sha256hex(secret) — redeemTvLogin's lookup key; the secret
//                            itself is stored nowhere
//   userCodeHash  string     sha256hex(TV_LOGIN_CODE_PEPPER + userCode) — raw code never stored
//   status        "pending" | "approved" | "redeemed"   ← what the TV's listener reads
//   tvlabel       string     server-derived "<manufacturer> <model>", else "Android TV".
//                            Always a single line (control / format characters are
//                            stripped in sanitiseDevice — see the logging note below).
//                            The phone receives it as `tvName` (2026-09-18: it used to be
//                            the Settings device name, which is a person's name as often
//                            as not — that value now lives in device.settingsdevicename)
//   device        map        the TV's metadata, sanitised flat to TV_LOGIN_DEVICE_KEYS —
//                            every key present, null when the TV did not send it
//   createdAt     Timestamp  (server)
//   expiresAt     Timestamp  createdAt + 10 min (Timestamp.fromMillis(Date.now() + TTL))
//   approvedUid   string | null      approvedAt  Timestamp | null
//   profileId     string | null      the approver's profile doc id, resolved server-side
//                                    by email at approval (best-effort: null when nothing
//                                    matched or the lookup failed — never blocks approval)
//   profileCollection  "profile_data" | "new_user_data" | null
//   redeemedAt    Timestamp | null
//   updatedAt     Timestamp  (server) — stamped by the approve and redeem flips
//                            (absent while pending)
//
// kind "failure" — one per WRONG code (`wrong_code` only: a malformed code is
// invalid-argument before any lookup, an already-used and an expired code are
// not counted), the per-approver lockout (auto id, no client access):
//   kind          "failure"
//   approverUid   string     request.auth.uid of the phone that guessed
//   at            Timestamp  (server)
//   expiresAt     Timestamp  now + TV_LOGIN_LOCKOUT_WINDOW_MS (15 min) — the record
//                            counts while expiresAt > now, then it is dead weight
//                            until the cleanup sweeps it
// approveTvLogin counts the caller's live failure records INSIDE its
// transaction, before the code lookup, with the equality-only query
// kind == "failure" && approverUid == uid, limit 30 (no composite index):
// TV_LOGIN_LOCKOUT_MAX or more live → resource-exhausted; a miss tx.create()s
// the new record in the same commit. PHANTOM INSERTS: a Firestore transaction
// locks the documents it READ, not a query's result set, so two concurrent
// guesses from the same uid can each count N and both create their record —
// a couple of extra guesses can slip through around the threshold. Against a
// 23^8 (≈ 7.8 × 10^10) code space that is acceptable. The limit(30) can only
// under-count once one uid has piled up more than 30 records inside the
// ~1 h 15 min before the cleanup sweeps them — same verdict. A failure record
// carries neither secretHash nor userCodeHash, so the code lookup
// (userCodeHash ==) and the redeem lookup (secretHash ==) never see one.
//
// kind "castgrant" — one per Cast from the phone app (2026-09-22, Cast pass
// 2): the sign-in hand-over for Google Cast Connect. The SIGNED-IN phone
// calls `createTvCastGrant` (Firebase Auth required, no input) right before
// it launches the TV app over Cast, and puts the returned `credentials`
// string — `eiflix-cast/1:<uid>:<secret>` — into the Cast launch's
// CredentialsData. The TV app reads it at launch: already signed in as that
// uid → nothing to do; otherwise it calls the UNCHANGED `redeemTvLogin`
// with the secret, runs its account gate on the token, signs the previous
// viewer out and itself in as the caster, and only then plays. Born
// `approved` — there is no code and nobody to approve it, the caller IS the
// approver — so `redeemTvLogin` finds it by secretHash and treats it exactly
// like an approved request (its +30 s grace applies to the 5-minute expiry):
//   kind          "castgrant"
//   secretHash    string     sha256hex(secret) — the secret itself is stored nowhere
//   userCodeHash  null       so approveTvLogin's code lookup (userCodeHash ==) can never match it
//   status        "approved" | "redeemed"
//   tvlabel       null       no TV asked; the phone does not know which TV yet
//   device        null
//   createdAt     Timestamp  (server)       approvedAt  Timestamp (server) — same instant
//   expiresAt     Timestamp  createdAt + TV_CAST_GRANT_TTL_MS (5 min — long enough for the
//                            Cast dialog and the TV app's cold start, short enough that a
//                            grant left in a phone's memory is soon worthless)
//   approvedUid   string     request.auth.uid of the phone — never client input
//   profileId / profileCollection   resolved from the caller's email exactly as approveTvLogin
//                            does (best-effort, null when nothing matched)
//   redeemedAt    Timestamp | null      updatedAt  Timestamp (server)
// The uid rides in the credentials string only so the TV can skip a redeem
// when it is already that viewer; the secret is the proof. Every field the
// three lookups key on is present, so a grant and a request never collide.
// createTvLoginRequest's cleanup sweeps grants too (same expiresAt query);
// createTvCastGrant runs the same best-effort sweep, so phones that cast
// every day keep the collection tidy without a TV ever asking for a code.
//
// Production rule (owner deploys by hand in the Console, inside the existing
// documents match) — REQUIRED for the phone path:
//   match /tvLoginRequests/{id} {
//     allow get: if true;            // the signed-out TV listens to its own request by id
//     allow list, write: if false;
//   }
// (Firestore evaluates a single-document listener as `get`.) What a `get`
// exposes to whoever holds an id: the two hashes (never the secret or the
// code), the TV's own device object, tvlabel, and approvedUid / profileId /
// profileCollection after approval. The id is a 20-character random string
// returned only to the requesting TV; `list` is denied, so ids cannot be
// discovered (a failure record's id is never handed out at all). Until the
// rule is live the TV's listener fails PERMISSION_DENIED, every TV shows
// "Sign in with your phone" as unavailable and stops that path
// (email/password stays). There is no polling fallback — deploying the
// functions without this rule disables phone sign-in on every TV in the
// field. createTvLoginRequest's best-effort cleanup is ONE query,
// expiresAt < now − 1 h, limit 20, and sweeps requests and failure records
// alike (there is no scheduled job).
//
// App-open log tvuserlogs/{autoId}: NOT written by this file. Since 2026-09-18
// pass 3 the TV client adds one document per Activity ON_START straight into
// Firestore with the client SDK (auto id via add(); `uid` = the signed-in
// Firebase uid; flat fields email, profileid, profilecollection, datetime
// (server), clientdatetime, opentype, signinmethod, sessionid, platform_name
// and every TV_LOGIN_DEVICE_KEYS key). The former `logTvAppOpen` callable is
// gone, so the production ruleset must carry this rule (owner deploys it by
// hand in the Console, inside the existing documents match):
//   match /tvuserlogs/{logid} {
//     allow create: if request.auth != null
//                   && request.resource.data.uid == request.auth.uid;
//     allow read, update, delete: if false;
//   }
// Create-only, own-uid-only: a TV may add its own open, never read or rewrite
// any. Until that rule is live the TV's write is PERMISSION_DENIED.
//
// The device secret and the custom token are NEVER logged, nor is the device
// object, nor the secret's hash — log lines carry states, the formatted user
// code, uids, the tvlabel and a request's auto doc id (`req <id>`). The
// tvlabel is the only TV-controlled text that reaches a log line (and the
// phone's dialog, as `tvName`); it is single-line by construction —
// `sanitiseDevice` strips every control / format character (Unicode Cc and
// Cf: newlines, tabs, NUL, C1 controls, zero-width and bidi overrides) before
// capping, so an unauthenticated createTvLoginRequest caller cannot forge a
// second log line (CWE-117) or a multi-line / reversed label on the phone.

const { Timestamp } = require("firebase-admin/firestore");

const TV_LOGIN_COLLECTION = "tvLoginRequests"; // kind "request" AND kind "failure" documents (2026-09-21 pass 5 — the only login collection)
const TV_LOGIN_ALPHABET = "CDFHJKMNPQRTVWX23456789"; // 23 symbols, no vowels, no look-alikes
const TV_LOGIN_CODE_LENGTH = 8;
const TV_LOGIN_TTL_MS = 10 * 60 * 1000;
const TV_LOGIN_POLL_INTERVAL_S = 5; // `intervalSeconds` in the create / redeem responses — the unchanged RFC 8628 wire shape only; the TV does not poll (2026-09-21)
const TV_LOGIN_LOCKOUT_MAX = 10;
const TV_LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // a kind "failure" record's expiresAt = now + this
const TV_LOGIN_LOCKOUT_QUERY_LIMIT = 30; // failure records read per approve attempt (equality-only query, no composite index)
const TV_LOGIN_REDEEM_GRACE_MS = 30 * 1000; // an approval made just before expiresAt must still be collectable by the TV's redeem after the listener reports approved (its countdown lags the server by the create latency)
const TV_CAST_GRANT_TTL_MS = 5 * 60 * 1000; // a kind "castgrant" document's expiresAt = now + this (2026-09-22): the Cast dialog plus the TV app's cold start, with room to spare
const TV_LOGIN_VERIFICATION_URL = "https://eiflix.com/tv";
const TV_LOGIN_CODE_PEPPER = "eiflix-tv-login:";
const TV_LOGIN_ENFORCE_APP_CHECK = false; // flip once com.eiflix.tv is registered with Play Integrity AND the TV ships App Check

// 2026-09-18: device metadata and profileId. Constants only — the
// sanitising / lookup helpers that use them are closures per handler.
const TV_LOGIN_PROFILE_COLLECTIONS = ["profile_data", "new_user_data"]; // queried in this order, first hit wins (the TV's gate does the same)
// The device metadata schema (spec §2), in Console order. `sanitiseDevice`
// keeps exactly these keys — unknown ones are dropped, missing ones stored as
// null — so every stored object shows the whole schema. Keys not listed in
// the NUMBER / BOOLEAN sets are strings: control / format characters
// (Unicode Cc, Cf) stripped, trimmed, then capped at
// TV_LOGIN_DEVICE_STRING_MAX code points (the two LONG ones at 160) — code
// points, not UTF-16 units, so a cap never splits a surrogate pair.
const TV_LOGIN_DEVICE_KEYS = [
  "ostype",
  "osversion",
  "sdkint",
  "securitypatch",
  "manufacturer",
  "brand",
  "model",
  "device",
  "product",
  "hardware",
  "board",
  "buildid",
  "fingerprint",
  "settingsdevicename",
  "istv",
  "isemulator",
  "hasgms",
  "gmsversion",
  "screenwidthpx",
  "screenheightpx",
  "densitydpi",
  "screenwidthdp",
  "screenheightdp",
  "refreshratehz",
  "totalmemorymb",
  "lowram",
  "supportedabis",
  "androidid",
  "installid",
  "locale",
  "timezone",
  "appversion",
  "appversioncode",
  "apppackage",
  "appbuildtype",
  "networktype",
  "networkmetered",
];
const TV_LOGIN_DEVICE_NUMBER_KEYS = [
  "sdkint",
  "screenwidthpx",
  "screenheightpx",
  "densitydpi",
  "screenwidthdp",
  "screenheightdp",
  "refreshratehz",
  "totalmemorymb",
  "appversioncode",
];
const TV_LOGIN_DEVICE_BOOLEAN_KEYS = ["istv", "isemulator", "hasgms", "lowram", "networkmetered"];
const TV_LOGIN_DEVICE_LONG_STRING_KEYS = ["fingerprint", "supportedabis"];
const TV_LOGIN_DEVICE_STRING_MAX = 64;
const TV_LOGIN_DEVICE_LONG_STRING_MAX = 160;

/**
 * TV → issues a { userCode, secret } pair. No Firebase user required (the TV
 * is signed out); App Check gates it once TV_LOGIN_ENFORCE_APP_CHECK flips.
 * Input:  { device?: { …TV_LOGIN_DEVICE_KEYS… } } — the TV's metadata (section
 *         note), stored flat and sanitised; the source of the `tvlabel` the
 *         phone later sees as `tvName`. Nothing of it is echoed back.
 * Output: { userCode "KX7M-4PQD", secret (base64url, 43 chars), expiresInSeconds,
 *           intervalSeconds (RFC 8628 wire shape only — the TV does not poll),
 *           verificationUrl, verificationUrlComplete,
 *           requestId (the auto id of tvLoginRequests/{id} — the TV listens to
 *           that document itself; 2026-09-21 pass 5, no status mirror) }
 * Writes one kind "request" document; a failed write throws `internal` so the
 * TV retries with backoff.
 */
exports.createTvLoginRequest = onCall(
  {
    region: "us-central1",
    enforceAppCheck: TV_LOGIN_ENFORCE_APP_CHECK,
    consumeAppCheckToken: TV_LOGIN_ENFORCE_APP_CHECK,
  },
  async (request) => {
    // Self-contained helpers (see the section note) — duplicated on purpose.
    const sha256hex = (s) =>
      crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
    const base64url = (buf) =>
      buf
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    const formatCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
    const timestampMillis = (t) =>
      t && typeof t.toMillis === "function" ? t.toMillis() : 0;
    // The TV's metadata, flattened to the spec §2 schema: exactly the
    // TV_LOGIN_DEVICE_KEYS, every one present. A string has its control /
    // format characters stripped, is trimmed and capped (64 code points;
    // fingerprint / supportedabis 160), a number must be finite, a boolean
    // must be a boolean; anything else — missing, wrong type, empty — is
    // stored as null. Unknown keys are dropped. Nothing is coerced across
    // types, so a Console row always reads the way the TV meant it.
    const sanitiseDevice = (raw) => {
      const source =
        raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
      const clean = {};
      for (const key of TV_LOGIN_DEVICE_KEYS) {
        const value = source[key];
        if (TV_LOGIN_DEVICE_NUMBER_KEYS.includes(key)) {
          clean[key] =
            typeof value === "number" && Number.isFinite(value) ? value : null;
        } else if (TV_LOGIN_DEVICE_BOOLEAN_KEYS.includes(key)) {
          clean[key] = typeof value === "boolean" ? value : null;
        } else {
          const max = TV_LOGIN_DEVICE_LONG_STRING_KEYS.includes(key)
            ? TV_LOGIN_DEVICE_LONG_STRING_MAX
            : TV_LOGIN_DEVICE_STRING_MAX;
          // Control / format characters (Unicode Cc: NUL, \t, \n, \r, DEL,
          // the C1 range; Cf: zero-width joiners / spaces, bidi marks and
          // overrides, BOM) are stripped FIRST — the caller is unauthenticated
          // and `manufacturer` + `model` become the tvlabel that is quoted in
          // the "issued" log line and shown on the phone as `tvName`, so a
          // newline would let a TV forge a second log line and a bidi
          // override would let it reverse the label on screen. Nothing the
          // TV legitimately reports (Build.*, the Settings device name)
          // contains them. Strip, then trim — trim() does not know the
          // zero-width characters, so a leading one would otherwise shield
          // a leading space.
          // Capped by code point, not UTF-16 unit: a cut between the two
          // halves of an emoji / astral character would store a lone
          // surrogate, which Firestore rejects (a proto3 string must be
          // valid UTF-8) — and this TV could then never be issued a code.
          // toWellFormed() turns a lone surrogate the client itself sent
          // into U+FFFD for the same reason (a lone surrogate is Cs, not
          // Cc / Cf, so the strip leaves it for toWellFormed()).
          const text =
            typeof value === "string"
              ? Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim())
                  .slice(0, max)
                  .join("")
                  .toWellFormed()
              : "";
          clean[key] = text || null;
        }
      }
      return clean;
    };
    // The label the phone shows: manufacturer + model from the sanitised
    // metadata, "Android TV" when the TV reported neither. Single-line by
    // construction — both parts went through sanitiseDevice's strip.
    const tvLabelOf = (device) =>
      [device.manufacturer, device.model]
        .filter((part) => typeof part === "string" && part.length > 0)
        .join(" ") || "Android TV";

    // Inert until TV_LOGIN_ENFORCE_APP_CHECK flips: a replayed limited-use
    // App Check token is refused (the design's replay control).
    if (TV_LOGIN_ENFORCE_APP_CHECK && request.app && request.app.alreadyConsumed) {
      throw new HttpsError("permission-denied", "App Check token already used.");
    }

    const data =
      request.data && typeof request.data === "object" ? request.data : {};
    const device = sanitiseDevice(data.device);
    const tvlabel = tvLabelOf(device);

    const db = getFirestore();
    const col = db.collection(TV_LOGIN_COLLECTION);
    const now = Date.now();

    // Device secret: 32 CSPRNG bytes → base64url (43 chars, no padding). Its
    // SHA-256 is stored as `secretHash` — redeemTvLogin's lookup key; the
    // secret itself goes to the TV and is stored nowhere. The document id is
    // a Firestore auto id (it used to be the hash).
    const secret = base64url(crypto.randomBytes(32));
    const secretHash = sha256hex(secret);
    const docRef = col.doc();

    // User code: 8 symbols from the alphabet, unique among LIVE requests
    // (pending and unexpired). Five tries, then give up.
    let userCode = null;
    let userCodeHash = null;
    for (let attempt = 0; attempt < 5 && !userCode; attempt++) {
      let candidate = "";
      for (let i = 0; i < TV_LOGIN_CODE_LENGTH; i++) {
        candidate += TV_LOGIN_ALPHABET[crypto.randomInt(TV_LOGIN_ALPHABET.length)];
      }
      const candidateHash = sha256hex(TV_LOGIN_CODE_PEPPER + candidate);
      const clash = await col.where("userCodeHash", "==", candidateHash).get();
      const live = clash.docs.some(
        (d) =>
          d.get("status") === "pending" &&
          timestampMillis(d.get("expiresAt")) > now
      );
      if (!live) {
        userCode = candidate;
        userCodeHash = candidateHash;
      }
    }
    if (!userCode) {
      console.error(
        "createTvLoginRequest: no unique user code in 5 tries"
      );
      throw new HttpsError("internal", "Could not issue a code. Please try again.");
    }

    // create() fails if the auto id already exists (never). This is the
    // document the signed-out TV listens to (readable by id under the rule in
    // the section note), so `kind` tells it apart from the failure records
    // that share the collection (2026-09-21 pass 5).
    const expiresAt = Timestamp.fromMillis(now + TV_LOGIN_TTL_MS);
    try {
      await docRef.create({
        kind: "request",
        secretHash,
        userCodeHash,
        status: "pending",
        tvlabel,
        device,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt,
        approvedUid: null,
        approvedAt: null,
        profileId: null,
        profileCollection: null,
        redeemedAt: null,
      });
    } catch (error) {
      console.error(`createTvLoginRequest: create failed: ${error.message}`);
      throw new HttpsError("internal", "Could not issue a code. Please try again.");
    }

    // Best-effort cleanup of documents more than an hour past their expiresAt
    // (there is no scheduled job): ONE query over the collection, so it
    // sweeps stale requests and dead failure records alike (2026-09-21 pass
    // 5 — both kinds carry expiresAt; nothing needs skipping and there is no
    // second collection to mirror the deletes into). 20 docs → 20 ops, well
    // under the batch limit. Errors are swallowed.
    try {
      const stale = await col
        .where("expiresAt", "<", Timestamp.fromMillis(now - 3600000))
        .limit(20)
        .get();
      if (!stale.empty) {
        const batch = db.batch();
        stale.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        console.log(
          `createTvLoginRequest: cleaned up ${stale.size} stale document(s)`
        );
      }
    } catch (error) {
      console.warn(`createTvLoginRequest: cleanup skipped: ${error.message}`);
    }

    const formatted = formatCode(userCode);
    console.log(`createTvLoginRequest: issued ${formatted} for "${tvlabel}"`);
    return {
      userCode: formatted,
      secret,
      expiresInSeconds: Math.round(TV_LOGIN_TTL_MS / 1000),
      intervalSeconds: TV_LOGIN_POLL_INTERVAL_S,
      verificationUrl: TV_LOGIN_VERIFICATION_URL,
      verificationUrlComplete: `${TV_LOGIN_VERIFICATION_URL}?code=${userCode}`,
      requestId: docRef.id, // the TV listens to tvLoginRequests/{requestId} — this very document (2026-09-21 pass 5)
    };
  }
);

/**
 * Phone → looks up / approves a code shown on a TV. Firebase Auth required.
 * `approvedUid` is ALWAYS request.auth.uid — the client sends a code and a
 * yes, never an account.
 * Input:  { userCode, action?: "lookup" | "approve" (default "approve") }
 * Output: lookup  → { status: "pending", userCode, tvName, expiresAtMillis }
 *         approve → { ok: true, userCode, tvName }
 * `tvName` is the stored `tvlabel` (manufacturer + model reported by the TV,
 * else "Android TV") — the wire name is unchanged, its meaning is not.
 * An approval also records the approver's profile (`profileId`,
 * `profileCollection`), resolved server-side from the account email the way
 * the TV's gate does; a failed lookup stores nulls and never blocks.
 * Business rejections are failed-precondition + details.reason
 * ("wrong_code" | "already_used" | "expired") so the phone can tell them from
 * a not-found that means "function not deployed"; lockout is
 * resource-exhausted; a malformed code is invalid-argument (not counted).
 */
exports.approveTvLogin = onCall(
  { region: "us-central1" },
  async (request) => {
    // Self-contained helpers (see the section note) — duplicated on purpose.
    const sha256hex = (s) =>
      crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
    const formatCode = (c) => `${c.slice(0, 4)}-${c.slice(4)}`;
    const normaliseCode = (raw) =>
      String(raw == null ? "" : raw).toUpperCase().replace(/[-\s]/g, "");
    const isValidCode = (c) =>
      c.length === TV_LOGIN_CODE_LENGTH &&
      [...c].every((ch) => TV_LOGIN_ALPHABET.includes(ch));
    const timestampMillis = (t) =>
      t && typeof t.toMillis === "function" ? t.toMillis() : 0;
    const REJECT = {
      wrong_code: "That code doesn't match. Check the TV and try again.",
      already_used:
        "This code has already been used. If you didn't approve this, check your TV.",
      expired: "That code has expired. Your TV shows a new one.",
    };
    const rejection = (reason) =>
      new HttpsError("failed-precondition", REJECT[reason], { reason });
    // The caller's account email: the ID-token claim, else the Auth user
    // record (a custom-token session may carry no claim). Trimmed and
    // lowercased — the profile collections hold emails in that form and the
    // TV's gate matches on it. "" when the account has none. Throws on an
    // Auth error; the caller decides whether that matters.
    const resolveEmail = async (uid, token) => {
      let email = token && typeof token.email === "string" ? token.email : "";
      if (!email.trim()) {
        const user = await getAuth().getUser(uid);
        email = user && typeof user.email === "string" ? user.email : "";
      }
      return email.trim().toLowerCase();
    };
    // The TV gate's lookup, server-side: `email ==` in profile_data, then
    // new_user_data, first hit wins. { profileId: null, profileCollection:
    // null } when nothing matches; throws on a Firestore error.
    const findProfile = async (db, email) => {
      for (const collection of TV_LOGIN_PROFILE_COLLECTIONS) {
        const hit = await db
          .collection(collection)
          .where("email", "==", email)
          .limit(1)
          .get();
        if (!hit.empty) {
          return { profileId: hit.docs[0].id, profileCollection: collection };
        }
      }
      return { profileId: null, profileCollection: null };
    };

    // 1. A signed-in phone.
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign in to the EiFlix app first.");
    }
    const uid = request.auth.uid;

    // 2. Normalise + validate. A malformed code never reaches the lockout.
    const data =
      request.data && typeof request.data === "object" ? request.data : {};
    const userCode = normaliseCode(data.userCode);
    if (!isValidCode(userCode)) {
      throw new HttpsError(
        "invalid-argument",
        "Enter the 8-character code shown on your TV."
      );
    }
    const action =
      data.action == null || data.action === "" ? "approve" : String(data.action);
    if (action !== "lookup" && action !== "approve") {
      throw new HttpsError(
        "invalid-argument",
        'Unknown "action" — expected "lookup" or "approve".'
      );
    }
    const formatted = formatCode(userCode);
    const userCodeHash = sha256hex(TV_LOGIN_CODE_PEPPER + userCode);

    const db = getFirestore();
    const col = db.collection(TV_LOGIN_COLLECTION);
    const now = Date.now();

    // 3+4. Lockout check and lookup in ONE transaction. The lockout is the
    //    caller's kind "failure" records in this same collection (2026-09-21
    //    pass 5 — the separate lockout collection is gone): the equality-only query
    //    kind == "failure" && approverUid == uid (no composite index) is
    //    read INSIDE the transaction before the code lookup, and only the
    //    records whose expiresAt is still ahead of now count; a miss
    //    tx.create()s its own record in the same commit, so about
    //    TV_LOGIN_LOCKOUT_MAX not-found codes are evaluated per window. A
    //    transaction locks the documents it read, not the query's result
    //    set, so two concurrent guesses can each count N and both insert
    //    (phantom insert) — a couple of extra guesses around the threshold,
    //    acceptable against a 23^8 code space (section note). Verdicts are
    //    RETURNED, not thrown, so the recorded failure is committed before
    //    the HttpsError goes out. A live code, an already-used one and an
    //    expired one write nothing.
    const failureQuery = col
      .where("kind", "==", "failure")
      .where("approverUid", "==", uid)
      .limit(TV_LOGIN_LOCKOUT_QUERY_LIMIT);
    const codeQuery = col.where("userCodeHash", "==", userCodeHash);
    const verdict = await db.runTransaction(async (tx) => {
      const failureSnap = await tx.get(failureQuery);
      const liveFailures = failureSnap.docs.filter(
        (d) => timestampMillis(d.get("expiresAt")) > now
      ).length;
      if (liveFailures >= TV_LOGIN_LOCKOUT_MAX) {
        return { kind: "locked_out", count: liveFailures };
      }
      // Lookup by the peppered hash; a live (pending, unexpired) doc wins.
      const matches = await tx.get(codeQuery);
      const target =
        matches.docs.find(
          (d) =>
            d.get("status") === "pending" &&
            timestampMillis(d.get("expiresAt")) > now
        ) || null;
      if (target) {
        return { kind: "live", target };
      }
      if (matches.empty) {
        // Not a code we issued: this one counts, in this very commit — a new
        // kind "failure" record with an auto id (create, never set: an auto
        // id clash is impossible and a silent overwrite would be a bug).
        tx.create(col.doc(), {
          kind: "failure",
          approverUid: uid,
          at: FieldValue.serverTimestamp(),
          expiresAt: Timestamp.fromMillis(now + TV_LOGIN_LOCKOUT_WINDOW_MS),
        });
        return { kind: "wrong_code", count: liveFailures + 1 };
      }
      // Best match: the most recently created request for this code.
      const best = [...matches.docs].sort(
        (a, b) =>
          timestampMillis(b.get("createdAt")) - timestampMillis(a.get("createdAt"))
      )[0];
      const status = best.get("status");
      if (status === "approved" || status === "redeemed") {
        return { kind: "already_used", status };
      }
      return { kind: "expired" };
    });

    if (verdict.kind === "locked_out") {
      console.warn(
        `approveTvLogin: uid ${uid} locked out (${verdict.count} failures in window)`
      );
      throw new HttpsError(
        "resource-exhausted",
        "Too many wrong codes. Try again in 15 minutes, or sign in on the TV with your email and password."
      );
    }
    if (verdict.kind === "wrong_code") {
      console.log(
        `approveTvLogin: ${formatted} not found (uid ${uid}, ` +
          `${verdict.count} failure(s) in window)`
      );
      throw rejection("wrong_code");
    }
    if (verdict.kind === "already_used") {
      console.log(`approveTvLogin: ${formatted} already ${verdict.status} (uid ${uid})`);
      throw rejection("already_used");
    }
    if (verdict.kind === "expired") {
      console.log(`approveTvLogin: ${formatted} expired (uid ${uid})`);
      throw rejection("expired");
    }
    const target = verdict.target;

    // What the phone shows: the server-derived label (model), never the
    // Settings device name.
    const tvName = String(target.get("tvlabel") || "Android TV");

    // 5. Lookup only — nothing changes.
    if (action === "lookup") {
      console.log(`approveTvLogin: ${formatted} looked up by uid ${uid}`);
      return {
        status: "pending",
        userCode: formatted,
        tvName,
        expiresAtMillis: timestampMillis(target.get("expiresAt")),
      };
    }

    // 6. Approve — first the approver's profile, by email, BEFORE the
    //    transaction (an Auth call cannot run inside one, and the queries
    //    need not). Best-effort: a failure of either step logs a warning and
    //    stores nulls; the approval itself never waits on it.
    let profileId = null;
    let profileCollection = null;
    try {
      const email = await resolveEmail(uid, request.auth.token);
      if (email) {
        const hit = await findProfile(db, email);
        profileId = hit.profileId;
        profileCollection = hit.profileCollection;
      }
      if (!profileId) {
        console.warn(`approveTvLogin: ${formatted}: no profile matched for uid ${uid}`);
      }
    } catch (error) {
      // SDK error text only.
      console.warn(
        `approveTvLogin: ${formatted}: profile lookup failed for uid ${uid}: ${error.message}`
      );
    }

    // 7. Then the write: re-read inside a transaction with a status ==
    //    "pending" precondition; approvedUid is the caller's uid, full stop,
    //    and the profile lands in the same commit. This request document IS
    //    what the TV is listening to (2026-09-21 pass 5 — no status mirror),
    //    so the flip to `approved` plus updatedAt is its real-time signal.
    const targetRef = target.ref;
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(targetRef);
      if (!fresh.exists) {
        throw rejection("wrong_code");
      }
      const status = fresh.get("status");
      if (status === "approved" || status === "redeemed") {
        throw rejection("already_used");
      }
      if (
        status !== "pending" ||
        timestampMillis(fresh.get("expiresAt")) <= Date.now()
      ) {
        throw rejection("expired");
      }
      tx.update(targetRef, {
        status: "approved",
        approvedUid: uid,
        approvedAt: FieldValue.serverTimestamp(),
        profileId,
        profileCollection,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });

    console.log(`approveTvLogin: ${formatted} approved by uid ${uid}`);
    return { ok: true, userCode: formatted, tvName };
  }
);

/**
 * TV → redeems with its device secret: called ONCE per approval, when its
 * listener on tvLoginRequests/{requestId} reports `approved` (2026-09-21
 * pass 5 — the request document itself, no status mirror), and retried
 * with backoff (2/4/8 s, visibly) on an `internal` or network failure. There
 * is no polling path: if the listener cannot attach the TV shows the failure
 * and stops the phone path (owner rule, 2026-09-21). No Firebase user; App
 * Check gates it once TV_LOGIN_ENFORCE_APP_CHECK flips. The approver's email
 * lookup and the custom token mint both run INSIDE the redeem transaction,
 * before the writes: a failure of either aborts the transaction, the request
 * stays `approved`, and the TV's backoff retry redeems it. The flip to
 * `redeemed` stamps updatedAt on the same request document. An approval is
 * collectable only until expiresAt (+ TV_LOGIN_REDEEM_GRACE_MS); after that
 * the secret answers "expired" for good (the request is left as is — the TV
 * handles expiry by its own countdown). The token is returned exactly once
 * and never logged.
 * Input:  { secret }
 * Output: { status: "pending" | "expired" | "invalid", intervalSeconds }
 *         (intervalSeconds is the unchanged RFC 8628 wire shape; the TV ignores it)
 *      or { status: "approved", customToken, uid, email, profileId, profileCollection }
 *         (profileId / profileCollection are what approveTvLogin recorded — may
 *         be null; the TV's gate resolves the profile itself and stays authoritative)
 */
exports.redeemTvLogin = onCall(
  {
    region: "us-central1",
    enforceAppCheck: TV_LOGIN_ENFORCE_APP_CHECK,
    consumeAppCheckToken: TV_LOGIN_ENFORCE_APP_CHECK,
  },
  async (request) => {
    // Self-contained helpers (see the section note) — duplicated on purpose.
    const sha256hex = (s) =>
      crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
    const timestampMillis = (t) =>
      t && typeof t.toMillis === "function" ? t.toMillis() : 0;
    const poll = (status) => ({ status, intervalSeconds: TV_LOGIN_POLL_INTERVAL_S }); // RFC 8628 wire shape; the TV does not poll

    // Inert until TV_LOGIN_ENFORCE_APP_CHECK flips (see createTvLoginRequest).
    if (TV_LOGIN_ENFORCE_APP_CHECK && request.app && request.app.alreadyConsumed) {
      throw new HttpsError("permission-denied", "App Check token already used.");
    }

    // 1. Shape only — never echoed, never logged.
    const data =
      request.data && typeof request.data === "object" ? request.data : {};
    const secret = typeof data.secret === "string" ? data.secret : "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
      throw new HttpsError("invalid-argument", "A device secret is required.");
    }

    // 2. The request is found by `secretHash` (the SHA-256 of the secret) —
    //    the document id is a Firestore auto id, so this is a query, both
    //    here and again inside the transaction below. No match → "invalid".
    const db = getFirestore();
    const bySecret = db
      .collection(TV_LOGIN_COLLECTION)
      .where("secretHash", "==", sha256hex(secret))
      .limit(1);

    const found = await bySecret.get();
    if (found.empty) {
      return poll("invalid");
    }
    const snap = found.docs[0];
    const docRef = snap.ref;
    const idTag = `req ${docRef.id}`; // the auto id — never the secret or its hash

    // 3. Not yet approved, or spent. An approved request is collectable only
    //    for the code's lifetime plus a short grace (the TV's countdown starts
    //    when the create response ARRIVES, so its redeem after the listener
    //    reports approved can land a few seconds after the server's
    //    expiresAt): the design's "approved, not expired, not redeemed". Past
    //    that the secret answers "expired" for good — nothing legitimate
    //    redeems that late, the TV has already rotated — and
    //    createTvLoginRequest's cleanup removes the doc later.
    const status = snap.get("status");
    const expiresAtMillis = timestampMillis(snap.get("expiresAt"));
    if (status === "pending") {
      if (expiresAtMillis <= Date.now()) {
        return poll("expired");
      }
      return poll("pending");
    }
    if (status !== "approved") {
      // "redeemed" (or anything unexpected): this secret is finished.
      return poll("invalid");
    }
    if (expiresAtMillis + TV_LOGIN_REDEEM_GRACE_MS <= Date.now()) {
      console.log(`redeemTvLogin: ${idTag} approved but expired before redeem`);
      return poll("expired");
    }

    // 4. Approved → redeem exactly once. Reads first (the request again, by
    //    secretHash through tx.get(query), then the approver's email), then
    //    the mint, then the one write (the request itself). The email
    //    lookup runs INSIDE the transaction next to the mint so a transient
    //    Identity Toolkit failure throws HttpsError("internal") — not a
    //    retryable Firestore code, so runTransaction rolls back and rethrows —
    //    and the request stays `approved` for the TV's backoff retry. Only a
    //    MISSING approver (deleted after approving) yields email: null; the
    //    TV treats a null email as "no account", which is final, so a failed
    //    lookup must never be reported that way.
    const outcome = await db.runTransaction(async (tx) => {
      const again = await tx.get(bySecret);
      const fresh = again.empty ? null : again.docs[0];
      if (!fresh || fresh.get("status") !== "approved") {
        return { verdict: "invalid" };
      }
      if (
        timestampMillis(fresh.get("expiresAt")) + TV_LOGIN_REDEEM_GRACE_MS <=
        Date.now()
      ) {
        return { verdict: "expired" };
      }
      const approvedUid = fresh.get("approvedUid");
      if (typeof approvedUid !== "string" || !approvedUid) {
        console.error(`redeemTvLogin: ${idTag} is approved without an approvedUid`);
        return { verdict: "invalid" };
      }
      // The profile approveTvLogin recorded next to the uid (null when it
      // matched nothing or the lookup failed). Passed through, never trusted
      // for access: the TV's gate resolves the account itself.
      const storedProfileId = fresh.get("profileId");
      const storedProfileCollection = fresh.get("profileCollection");
      const profileId =
        typeof storedProfileId === "string" && storedProfileId
          ? storedProfileId
          : null;
      const profileCollection =
        typeof storedProfileCollection === "string" && storedProfileCollection
          ? storedProfileCollection
          : null;
      let email = null;
      try {
        const user = await getAuth().getUser(approvedUid);
        email = user && user.email ? user.email : null;
      } catch (error) {
        if (error && error.code === "auth/user-not-found") {
          console.warn(
            `redeemTvLogin: ${idTag} approver uid ${approvedUid} no longer exists`
          );
        } else {
          // SDK error text only.
          console.error(
            `redeemTvLogin: ${idTag} getUser failed for uid ${approvedUid}: ${error.message}`
          );
          throw new HttpsError("internal", "Could not sign the TV in. Trying again.");
        }
      }
      let customToken;
      try {
        customToken = await getAuth().createCustomToken(approvedUid);
      } catch (error) {
        // SDK error text only — the token does not exist at this point.
        console.error(
          `redeemTvLogin: ${idTag} createCustomToken failed for uid ${approvedUid}: ${error.message}`
        );
        throw new HttpsError("internal", "Could not sign the TV in. Trying again.");
      }
      // The TV's listener sees this `redeemed` on the same document and
      // ignores it (its own redeem is under way) — 2026-09-21 pass 5.
      tx.update(fresh.ref, {
        status: "redeemed",
        redeemedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        verdict: "redeemed",
        customToken,
        uid: approvedUid,
        email,
        profileId,
        profileCollection,
      };
    });

    if (outcome.verdict === "expired") {
      console.log(`redeemTvLogin: ${idTag} approved but expired before redeem`);
      return poll("expired");
    }
    if (outcome.verdict !== "redeemed") {
      return poll("invalid");
    }

    console.log(`redeemTvLogin: ${idTag} redeemed for uid ${outcome.uid}`);
    return {
      status: "approved",
      customToken: outcome.customToken,
      uid: outcome.uid,
      email: outcome.email,
      profileId: outcome.profileId,
      profileCollection: outcome.profileCollection,
    };
  }
);

/**
 * Phone → mints a Cast sign-in grant for ITSELF (2026-09-22, Cast pass 2).
 * Firebase Auth required; no input. The caller is the approver, so the
 * document is born `approved` with `approvedUid` = request.auth.uid — never
 * client input — and the phone hands the returned `credentials` string to the
 * TV inside the Cast launch. The TV redeems the secret through the unchanged
 * `redeemTvLogin`. App Check gates it once TV_LOGIN_ENFORCE_APP_CHECK flips,
 * like the other three. The approver's profile is resolved from the account
 * email exactly as approveTvLogin does (best-effort, nulls on a miss).
 * Input:  {} (ignored)
 * Output: { secret (base64url, 43 chars), uid, expiresInSeconds (300),
 *           credentials: "eiflix-cast/1:<uid>:<secret>" }
 * Writes one kind "castgrant" document; a failed write throws `internal`.
 * The secret is never logged — the log line names the grant's auto id and
 * the uid.
 */
exports.createTvCastGrant = onCall(
  {
    region: "us-central1",
    enforceAppCheck: TV_LOGIN_ENFORCE_APP_CHECK,
    consumeAppCheckToken: TV_LOGIN_ENFORCE_APP_CHECK,
  },
  async (request) => {
    // Self-contained helpers (see the section note) — duplicated on purpose.
    const sha256hex = (s) =>
      crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
    const base64url = (buf) =>
      buf
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    // The caller's account email: the ID-token claim, else the Auth user
    // record (a custom-token session may carry no claim). Trimmed and
    // lowercased — the profile collections hold emails in that form and the
    // TV's gate matches on it. "" when the account has none. Throws on an
    // Auth error; the caller decides whether that matters.
    const resolveEmail = async (uid, token) => {
      let email = token && typeof token.email === "string" ? token.email : "";
      if (!email.trim()) {
        const user = await getAuth().getUser(uid);
        email = user && typeof user.email === "string" ? user.email : "";
      }
      return email.trim().toLowerCase();
    };
    // The TV gate's lookup, server-side: `email ==` in profile_data, then
    // new_user_data, first hit wins. { profileId: null, profileCollection:
    // null } when nothing matches; throws on a Firestore error.
    const findProfile = async (db, email) => {
      for (const collection of TV_LOGIN_PROFILE_COLLECTIONS) {
        const hit = await db
          .collection(collection)
          .where("email", "==", email)
          .limit(1)
          .get();
        if (!hit.empty) {
          return { profileId: hit.docs[0].id, profileCollection: collection };
        }
      }
      return { profileId: null, profileCollection: null };
    };

    // Inert until TV_LOGIN_ENFORCE_APP_CHECK flips (see createTvLoginRequest).
    if (TV_LOGIN_ENFORCE_APP_CHECK && request.app && request.app.alreadyConsumed) {
      throw new HttpsError("permission-denied", "App Check token already used.");
    }

    // 1. A signed-in phone. Nothing is read from request.data.
    if (!request.auth || !request.auth.uid) {
      throw new HttpsError("unauthenticated", "Sign in to the EiFlix app first.");
    }
    const uid = request.auth.uid;

    const db = getFirestore();
    const col = db.collection(TV_LOGIN_COLLECTION);
    const now = Date.now();
    let profileId = null;
    let profileCollection = null;
    try {
      const email = await resolveEmail(uid, request.auth.token);
      if (email) {
        const hit = await findProfile(db, email);
        profileId = hit.profileId;
        profileCollection = hit.profileCollection;
      }
      if (!profileId) {
        console.warn(`createTvCastGrant: no profile matched for uid ${uid}`);
      }
    } catch (error) {
      // SDK error text only.
      console.warn(
        `createTvCastGrant: profile lookup failed for uid ${uid}: ${error.message}`
      );
    }
    const secret = base64url(crypto.randomBytes(32));
    const secretHash = sha256hex(secret);
    const docRef = col.doc();
    const expiresAt = Timestamp.fromMillis(now + TV_CAST_GRANT_TTL_MS);
    try {
      await docRef.create({
        kind: "castgrant",
        secretHash,
        userCodeHash: null,
        status: "approved",
        tvlabel: null,
        device: null,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt,
        approvedUid: uid,
        approvedAt: FieldValue.serverTimestamp(),
        profileId,
        profileCollection,
        redeemedAt: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (error) {
      console.error(`createTvCastGrant: create failed for uid ${uid}: ${error.message}`);
      throw new HttpsError("internal", "Could not prepare the cast. Please try again.");
    }

    try {
      const stale = await col
        .where("expiresAt", "<", Timestamp.fromMillis(now - 3600000))
        .limit(20)
        .get();
      if (!stale.empty) {
        const batch = db.batch();
        stale.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        console.log(
          `createTvCastGrant: cleaned up ${stale.size} stale document(s)`
        );
      }
    } catch (error) {
      console.warn(`createTvCastGrant: cleanup skipped: ${error.message}`);
    }

    // The auto id and the uid — never the secret or its hash.
    console.log(`createTvCastGrant: grant ${docRef.id} issued for uid ${uid}`);
    return {
      secret,
      uid,
      expiresInSeconds: Math.round(TV_CAST_GRANT_TTL_MS / 1000),
      credentials: `eiflix-cast/1:${uid}:${secret}`,
    };
  }
);

/**
 * EiFlix touchpoints -> Slack (operator 2026-10-28).
 *
 * The EiFlix operations dashboard's "Send to Slack" (Hot Leads Today) writes ONE `eiflixtouchpoints`
 * document per send:
 *   { docid, webhookdoc, heading, subheading, people: [{ name, email, phone, journey }], count, sentby,
 *     senton, status: 'pending' }
 * `heading` / `subheading` are whatever the screen that opened the dialog shows (e.g. the Hot Leads
 * side panel's title and caption) — nothing in the Slack message is fixed text, because the same
 * dialog is used from many screens.
 * This posts it to the webhook named by `webhookdoc` in `slack webhookurls` — in production only;
 * anywhere else it goes to `slackDevTest`, like every other Slack function here — and writes the
 * outcome back onto the same document, which the dashboard is watching:
 *   status 'sent' (+ channel, messages, webhookused) | 'failed' (+ error), processedon.
 * The webhook URL stays server-side. Each person is a label | value block (Name / Email / Phone /
 * Journey), easy to read and copy; 48 people per message (Slack caps a message at 50 blocks).
 */
exports.eiflixtouchpointslack = onDocumentCreated("eiflixtouchpoints/{docid}", async (event) => {
  const snap = event.data;
  if (!snap) return;
  const data = snap.data() || {};
  if (data.status && data.status !== 'pending') return;
  const finish = (fields) => snap.ref.update({ ...fields, processedon: FieldValue.serverTimestamp() });

  const people = Array.isArray(data.people) ? data.people : [];
  if (!people.length) return finish({ status: 'failed', error: 'Nobody to send' });

  const hookDoc = commonService.production === true ? (data.webhookdoc || 'eiflixhotleads') : 'slackDevTest';
  try {
    const hookSnap = await admin.firestore().collection('slack webhookurls').doc(hookDoc).get();
    const hook = hookSnap.exists ? hookSnap.data() : {};
    if (!hook.webhookurl) return finish({ status: 'failed', error: `No Slack webhook set up (${hookDoc})` });

    const messages = eiflixTouchpointSlackMessages(people, data.heading, data.subheading);
    for (const message of messages) await axios.post(hook.webhookurl, message);
    return finish({ status: 'sent', channel: hook.channel || '', messages: messages.length, webhookused: hookDoc });
  } catch (err) {
    const detail = err?.response?.data || err?.message || String(err);
    console.log('[eiflixtouchpointslack] failed', docidOf(event), detail);
    return finish({ status: 'failed', error: String(detail).slice(0, 300) });
  }
});

function docidOf(event) {
  return event?.params?.docid || '';
}

const TOUCHPOINT_FIELDS = [['Name', 'name'], ['Email', 'email'], ['Phone', 'phone'], ['Journey', 'journey']];
const TOUCHPOINT_PEOPLE_PER_MESSAGE = 48;
const slackEsc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The Slack payloads for one touchpoint send — pure, so it can be checked without Slack.
 * The caller's heading, the summary (subheading · head-count) in bold, then one block per person laid
 * out as two columns, label | value, one field per row:
 *   Name     Manoj Mm
 *   Email    mmmanoj@gmail.com
 *   Phone    +91 9980581119
 *   Journey  CPM upgrade
 * (section fields fill left-to-right, so alternating label/value gives exactly that). Nothing in the
 * message is fixed text. 48 people per message: header + summary + 48 sections = Slack's 50-block cap.
 * `fields` picks the rows per person (default Name / Email / Phone / Journey).
 */
function eiflixTouchpointSlackMessages(people, heading, subheading, fields = TOUCHPOINT_FIELDS) {
  const chunks = commonService.chunkArray(people, TOUCHPOINT_PEOPLE_PER_MESSAGE);
  const total = `${people.length} ${people.length === 1 ? 'person' : 'people'}`;
  const sub = String(subheading ?? '').trim();
  const summary = sub ? `${sub} · ${total}` : total;
  return chunks.map((chunk, i) => {
    const title = `${String(heading ?? '').trim() || 'Touchpoint'}${chunks.length > 1 ? ` (${i + 1}/${chunks.length})` : ''}`;
    return {
      text: `${title} — ${summary}`,
      blocks: [
        { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150), emoji: true } },
        { type: 'section', text: { type: 'mrkdwn', text: `*${slackEsc(summary)}*` } },
        ...chunk.map((p) => ({
          type: 'section',
          fields: fields.flatMap(([label, key]) => [
            { type: 'mrkdwn', text: `*${label}*` },
            { type: 'mrkdwn', text: slackEsc(String(p[key] ?? '').trim()) || '—' },
          ]),
        })),
      ],
    };
  });
}
exports.eiflixTouchpointSlackMessages = eiflixTouchpointSlackMessages;

// ── Zoom-call recording popup ─────────────────────────────────────────────
//
// A completed zoom call's recording can show a popup at a set second: the
// call's set in `workshopconfiguration.challenges[]` carries `showpopup`,
// `showpopupat` (seconds into the recording) and `popup` {title, description,
// buttonname, link, ...}. The app shows it and opens `popup.link` when the
// button is tapped, then calls `claimWorkshopCallPopup`. The FIRST tap marks
// the call claimed in the person's own copy of the workshop — `claimed: true`
// on that zoomcall set in `participant workshop/{id}.challenges[]` — and sends
// the popup's messages; any later tap finds it claimed and sends nothing.
// Send results are not stored (Cloud Functions logs only; the email's
// `email archive` row says whether Postmark sent it).
//
// The app only says WHICH call was claimed. What is sent, and to whom, is read
// here from the workshop and the profile, so the WATI key never leaves the
// server and nobody can send their own text or pick another number/address.
//
// Channels (CALL_POPUP_CHANNELS), each sent when the popup sets it up:
//  - whatsapp: `popup.watitemplate` + `popup.watimessage`, sent to WATI here.
//  - email: `popup.emailtemplate` (an `email templates` doc id) +
//    `popup.emailmessage`, handed to the `email archive` sender
//    (communication.sendBatchEmailTest sends it through Postmark).
//
// Offer "Enable send message" (same function): an `offer` activity in a set's
// `challenges[]` carries `sendmessage` (bool) and `offermessage` {watitemplate,
// watimessage, emailtemplate, emailmessage} — the popup's four channel keys.
// The app calls with `activityChallengeId` (the offer) next to `challengeId`
// (its set) when the person taps the offer. Once per person = `claimed: true`
// on the offer activity in their own copy (claimActivityOnce). Unlike the
// popup, nothing is claimed while the toggle is off or no channel is set up.
// Without `activityChallengeId` the call is the popup's, as before.
//
// Video popup (same function): a `video` activity in a set's `challenges[]`
// carries the zoom call's three keys (`showpopup`, `showpopupat`, `popup`),
// with the same channels. The app calls as for an offer: `activityChallengeId`
// = the video, `challengeId` = its set. It is claimed and sent as the zoom
// call's popup is, with `claimed: true` on the video activity in the person's
// own copy. Whether the id is an offer or a video is read from the live
// workshop, never taken from the app.

/** Platforms the app may report (kept on the email's archive row); anything else is ''. */
const CALL_POPUP_PLATFORMS = ["eiflixweb", "eiflixapp"];

/** WATI's label for these sends. */
const CALL_POPUP_WATI_BROADCAST = "Workshop Call Popup";

/** The popup email's Postmark tag (`broadcastname`). Its sender: workshopEmailFrom. */
const CALL_POPUP_EMAIL_BROADCAST = "Workshop Call Popup";

/**
 * The sender of an automatic workshop email (enrolment, call / video / offer popup) comes
 * from its template's Postmark server: a template on the EiFlix Workshop server
 * (POSTMARK_STARLABS_V6) is sent from EiFlix, anything else from StarLabs (operator
 * 2026-12-19). Only the address is set here: Postmark adds the display name and the
 * Reply-To saved on that sender ("Team EiFlix", replies to eiflix@antanoharini.com).
 * Emails sent by hand keep the From picked on StarLabs' Send screen.
 */
const WORKSHOP_EMAIL_FROM = "starlabs@excellenceinstallation.com";
const WORKSHOP_EMAIL_FROM_BY_SERVER = Object.freeze({
  POSTMARK_STARLABS_V6: "eiflix@antanoharini.com",
});
function workshopEmailFrom(templateDoc) {
  const server = String((templateDoc && templateDoc.servername) || "").trim();
  return Object.prototype.hasOwnProperty.call(WORKSHOP_EMAIL_FROM_BY_SERVER, server)
    ? WORKSHOP_EMAIL_FROM_BY_SERVER[server]
    : WORKSHOP_EMAIL_FROM;
}

/**
 * What a send is, so call, video and offer sends can be told apart: `log` starts the
 * Cloud Functions log lines, `watiBroadcast` is WATI's label, `emailBroadcast`
 * the email's Postmark tag (`broadcastname`), `archiveType` the `email archive`
 * row's `type`. The senders default to the popup's.
 */
const CALL_POPUP_KIND = {
  log: "claimWorkshopCallPopup:",
  watiBroadcast: CALL_POPUP_WATI_BROADCAST,
  emailBroadcast: CALL_POPUP_EMAIL_BROADCAST,
  archiveType: "workshopcallpopup",
};
const VIDEO_POPUP_KIND = {
  log: "claimWorkshopCallPopup: video",
  watiBroadcast: "Workshop Video Popup",
  emailBroadcast: "Workshop Video Popup",
  archiveType: "workshopvideopopup",
};
const OFFER_MESSAGE_KIND = {
  log: "claimWorkshopCallPopup: offer",
  watiBroadcast: "Workshop Offer Message",
  emailBroadcast: "Workshop Offer Message",
  archiveType: "workshopoffermessage",
};


/**
 * Whether the signed-in caller ([auth] of the onCall request) is the owner of
 * [profile] (a `profile_data` / `new_user_data` doc). The profile → uid bridge
 * is `user_ref`, then `firebaseuserref`, then `uid`; the apps themselves find
 * the profile by the sign-in email, so a matching email counts too.
 */
function callerOwnsProfile(auth, profile) {
  if (!auth || !auth.uid || !profile) {
    return false;
  }
  const uid = auth.uid;
  for (const key of ["user_ref", "firebaseuserref"]) {
    const ref = profile[key];
    if (ref && typeof ref === "object" && ref.id === uid) {
      return true;
    }
    if (typeof ref === "string" && ref.split("/").pop() === uid) {
      return true;
    }
  }
  if (profile.uid === uid) {
    return true;
  }
  const tokenEmail = String((auth.token && auth.token.email) || "").trim().toLowerCase();
  const profileEmail = String(profile.email || "").trim().toLowerCase();
  return tokenEmail !== "" && tokenEmail === profileEmail;
}

/**
 * The WhatsApp number for [profile] with its country code (digits only, as
 * WATI wants it), or null when there is no number.
 * `number` (profile_data) else `phonenumber` (new_user_data); `countrycode`
 * else `countryCode`, else +91 like the ads sender (resolveEiflixAdsContacts).
 * A number written with a leading + is already complete, and so is a long one
 * that already starts with the country code.
 */
function callPopupWhatsAppNumber(profile) {
  const raw = String((profile && (profile.number ?? profile.phonenumber)) ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) {
    return null;
  }
  if (raw.startsWith("+")) {
    return digits;
  }
  const code = String(profile.countrycode || profile.countryCode || "+91").replace(/\D/g, "") || "91";
  if (digits.length > 10 && digits.startsWith(code)) {
    return digits;
  }
  return code + digits;
}

/**
 * WATI template parameters from the popup's `watimessage` map (template slot
 * → value). `{{name}}` becomes [name]; every other value is sent exactly as
 * written, only made WhatsApp-safe by watiTemplateValue (no line breaks).
 * No map (a template without variables) → no parameters.
 */
function callPopupWhatsAppParameters(watimessage, name) {
  const person = String(name ?? "").trim();
  const slots = watimessage && typeof watimessage === "object" && !Array.isArray(watimessage) ? watimessage : {};
  return Object.entries(slots).map(([slot, value]) => ({
    name: slot,
    value: watiTemplateValue(String(value ?? "").replace(/\{\{\s*name\s*\}\}/gi, person)),
  }));
}

/** Mustache path segments that must never become object keys. */
const CALL_POPUP_UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * The Postmark TemplateModel from the popup's `emailmessage` map (template
 * variable → value), filled like WhatsApp: `{{name}}` becomes [name]; every
 * other value is sent exactly as written. A dotted variable (`person.name`)
 * is nested (`{person: {name}}`), which is how Postmark looks it up; a name
 * that clashes with one already set (`a` and `a.b`) keeps the first.
 * No map (a template without variables) → an empty model.
 */
function callPopupEmailModel(emailmessage, name) {
  const person = String(name ?? "").trim();
  const slots = emailmessage && typeof emailmessage === "object" && !Array.isArray(emailmessage) ? emailmessage : {};
  const model = {};
  for (const [variable, value] of Object.entries(slots)) {
    const path = String(variable).split(".").map((part) => part.trim());
    if (path.some((part) => part === "" || CALL_POPUP_UNSAFE_KEYS.has(part))) {
      continue;
    }
    let node = model;
    let clash = false;
    for (const part of path.slice(0, -1)) {
      if (!Object.prototype.hasOwnProperty.call(node, part)) {
        node[part] = {};
      } else if (typeof node[part] !== "object") {
        clash = true;
        break;
      }
      node = node[part];
    }
    const last = path[path.length - 1];
    if (clash || Object.prototype.hasOwnProperty.call(node, last)) {
      continue;
    }
    node[last] = String(value ?? "").replace(/\{\{\s*name\s*\}\}/gi, person);
  }
  return model;
}

/**
 * Whether an `email templates` doc can be sent as it stands — the rule the
 * StarLabs picker uses, and the StarLabs email composer's (`templatevalidated`
 * true, `templatestatus` not 'rejected'): `active`, Postmark-`approved`, and
 * not edited since (an edit sets `templatevalidated` false until it is
 * approved again; until then Postmark still has the old alias/server/body).
 */
function callPopupEmailTemplateReady(t) {
  return !!t && t.active === true && t.postmarkstatus === "approved" &&
    t.templatevalidated === true && t.templatestatus !== "rejected";
}

/**
 * The template's own attachments, as the StarLabs composer copies them into
 * the archive row: `attachments` as stored ({name, url, type, size}) and
 * `postmarkAttachments` in Postmark's shape, which the archive sender fetches
 * and encodes (buildPostmarkAttachmentsFromUrls). Entries with no name or url
 * are left out.
 */
function callPopupEmailAttachments(t) {
  const list = (Array.isArray(t && t.attachments) ? t.attachments : []).filter(
    (a) => a && typeof a === "object" && a.name && a.url
  );
  return {
    attachments: list,
    postmarkAttachments: list.map((a) => ({
      Name: a.name,
      ContentType: a.type || "application/octet-stream",
      ContentUrl: a.url,
      ContentSize: a.size || 0,
    })),
  };
}

/**
 * Hands the popup's (or offer's) email, [ctx.message], to the `email archive`
 * sender: one archive row for
 * this person, in the same shape as the StarLabs composer and
 * commonService.createEmailArchiveDocument write (written here so a missing
 * or unready template is reported, not just logged). The template must pass
 * callPopupEmailTemplateReady; its attachments go with it. Delivery hold as
 * for WhatsApp (fails CLOSED); the archive sender checks it again before
 * sending. Tag and `type` come from [ctx.kind] (default: the popup's).
 */
async function sendCallPopupEmail(ctx) {
  const kind = ctx.kind || CALL_POPUP_KIND;
  const template = String(ctx.message.emailtemplate || "").trim();
  const heldIds = await commonService.getDeliveryHeldProfileIds();
  if (heldIds.has(String(ctx.profileId))) {
    return { status: "onhold", template };
  }
  const email = String((ctx.profile && ctx.profile.email) || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: "noemail", template };
  }
  const templateSnap = await ctx.db.collection("email templates").doc(template).get();
  const templateDoc = (templateSnap.exists && templateSnap.data()) || null;
  if (!templateDoc) {
    return { status: "failed", template, error: "Email template not found." };
  }
  if (!callPopupEmailTemplateReady(templateDoc)) {
    return { status: "failed", template, error: "Email template is not active, approved and validated." };
  }
  const archiveRef = ctx.db.collection("email archive").doc();
  await archiveRef.set({
    docid: archiveRef.id,
    body: templateDoc.htmlbody ?? null,
    broadcastname: kind.emailBroadcast,
    createdby: "automated",
    datamodel: callPopupEmailModel(ctx.message.emailmessage, ctx.profile.name),
    ...callPopupEmailAttachments(templateDoc),
    date: new Date(),
    emailid: [email],
    emailmap: [{ [email]: ctx.profileId }],
    fileUrl: "",
    from: workshopEmailFrom(templateDoc),
    notes: "",
    postmarktemplateid: templateDoc.postmarktemplateid || null,
    profileid: [ctx.profileId],
    sent: [],
    status: "send",
    servername: templateDoc.servername || null,
    subject: templateDoc.subject ?? null,
    templatedocid: templateDoc.docid || templateSnap.id,
    templateid: templateDoc.templateid || templateDoc.templatealias || null,
    variableoption: "automated",
    type: kind.archiveType,
    metadata: {
      participantworkshopid: ctx.participantRef.id,
      challengeid: ctx.challengeId,
      ...(ctx.activityChallengeId ? { activitychallengeid: ctx.activityChallengeId } : {}),
      platform: ctx.platform,
    },
  });
  return { status: "queued", template, archiveid: archiveRef.id };
}

/**
 * Sends the popup's (or offer's) WhatsApp template, from [ctx.message], to the
 * participant, labelled with [ctx.kind]'s broadcast (default: the popup's).
 * Delivery hold is
 * the system-wide rule (commonService.getDeliveryHeldProfileIds: a true
 * `deliveryonhold` on the profile_data OR the new_user_data doc) and fails
 * CLOSED: a hold that can't be read throws, so nothing is sent or marked.
 */
async function sendCallPopupWhatsApp(ctx) {
  const kind = ctx.kind || CALL_POPUP_KIND;
  const template = String(ctx.message.watitemplate || "").trim();
  const heldIds = await commonService.getDeliveryHeldProfileIds();
  if (heldIds.has(String(ctx.profileId))) {
    return { status: "onhold", template };
  }
  const phone = callPopupWhatsAppNumber(ctx.profile);
  if (!phone) {
    return { status: "nonumber", template };
  }
  const watiSnap = await ctx.db.collection("classify").doc("eventwati").get();
  const wati = (watiSnap.exists && watiSnap.data()) || {};
  if (!wati.apikey || !wati.serverid) {
    throw new Error("classify/eventwati has no apikey/serverid");
  }
  const response = await axios.post(
    `https://live-mt-server.wati.io/${wati.serverid}/api/v1/sendTemplateMessage?whatsappNumber=${phone}`,
    {
      template_name: template,
      broadcast_name: kind.watiBroadcast,
      parameters: callPopupWhatsAppParameters(ctx.message.watimessage, ctx.profile.name),
    },
    {
      headers: { Authorization: `Bearer ${wati.apikey}`, "Content-Type": "application/json" },
      timeout: 20000,
    }
  );
  const body = response.data || {};
  if (body.result === false || body.validWhatsAppNumber === false) {
    return { status: "failed", template, error: String(body.info || body.message || "WATI refused the message").slice(0, 300) };
  }
  return { status: "sent", template };
}

/**
 * The popup's message channels (an offer's `offermessage` uses the same keys).
 * `configured(popup)` says whether the CMS set
 * the channel up; `send(ctx)` sends it and returns {status, ...}: `sent`
 * (WhatsApp: WATI took it), `queued` (email: handed to the archive sender),
 * or why not (`onhold`, `nonumber`, `noemail`, `failed`).
 */
const CALL_POPUP_CHANNELS = {
  whatsapp: {
    // A template is enough: one with no variables is sent with no parameters.
    configured: (popup) => String(popup.watitemplate || "").trim() !== "",
    send: sendCallPopupWhatsApp,
  },
  email: {
    // The template's doc id; ids never contain "/" (it would be a path).
    configured: (popup) => {
      const id = String(popup.emailtemplate || "").trim();
      return id !== "" && !id.includes("/");
    },
    send: sendCallPopupEmail,
  },
};

/**
 * Marks call [ctx.challengeId] claimed in the person's own copy of the
 * workshop: `claimed: true` on that zoomcall set in
 * `participant workshop/{id}.challenges[]`. In a transaction, so two quick
 * taps can't both claim it. Firestore can't update one array element, so the
 * array is written back whole from the transaction's fresh read, every other
 * set and key as it was. Returns `claimed` (this tap), `alreadyclaimed`, or
 * `nocall` (the copy has no such call — nothing is sent then).
 */
async function claimCallPopupOnce(ctx) {
  return ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ctx.participantRef);
    const sets = snap.exists && Array.isArray(snap.get("challenges")) ? snap.get("challenges") : [];
    const index = sets.findIndex(
      (set) => set && typeof set === "object" && set.challengeid === ctx.challengeId && set.type === "zoomcall"
    );
    if (index < 0) {
      return "nocall";
    }
    if (sets[index].claimed === true) {
      return "alreadyclaimed";
    }
    const next = sets.slice();
    next[index] = { ...sets[index], claimed: true };
    tx.update(ctx.participantRef, { challenges: next });
    return "claimed";
  });
}

/**
 * Sends one channel; returns its status for the log and the reply. Nothing is
 * stored: the claim is already made, so a failure is not tried again. Log
 * lines start with [ctx.kind]'s `log` (default: the popup's).
 */
async function sendCallPopupChannel(ctx, channel, send) {
  const kind = ctx.kind || CALL_POPUP_KIND;
  try {
    const outcome = await send(ctx);
    if (outcome.status !== "sent" && outcome.status !== "queued") {
      console.warn(`${kind.log} ${channel} not sent`, outcome);
    }
    return outcome.status;
  } catch (error) {
    const detail = (error && error.response && error.response.data) || (error && error.message) || String(error);
    console.error(`${kind.log} ${channel} send failed`, detail);
    return "failed";
  }
}

/**
 * Sends every channel [ctx.message] sets up, in CALL_POPUP_CHANNELS order
 * (WhatsApp, then email), after this tap's claim: `result[channel]` = its
 * send status, or `notconfigured`.
 */
async function sendClaimedChannels(ctx, result) {
  for (const [channel, { configured, send }] of Object.entries(CALL_POPUP_CHANNELS)) {
    result[channel] = configured(ctx.message) ? await sendCallPopupChannel(ctx, channel, send) : "notconfigured";
  }
  return result;
}

/** The `popup` map of [holder] (a zoomcall set or a video activity) while its "Show popup" is on, else null. */
function shownPopup(holder) {
  const popup = holder && holder.showpopup === true ? holder.popup : null;
  return popup && typeof popup === "object" ? popup : null;
}

/**
 * The popup path: zoomcall set [ctx.challengeId] in the live config
 * [workshop]. Popup off, or not a zoom call → `notconfigured` and nothing
 * claimed; otherwise claimCallPopupOnce, then the popup's channels on the
 * first tap.
 */
async function claimCallPopup(ctx, workshop) {
  const call = (Array.isArray(workshop.challenges) ? workshop.challenges : []).find(
    (set) => set && set.challengeid === ctx.challengeId && set.type === "zoomcall"
  );
  const popup = shownPopup(call);
  if (!popup) {
    return { status: "notconfigured" };
  }
  const popupCtx = { ...ctx, message: popup, kind: CALL_POPUP_KIND };
  const result = { status: await claimCallPopupOnce(popupCtx) };
  if (result.status === "claimed") {
    await sendClaimedChannels(popupCtx, result);
  }
  return result;
}

/**
 * The offer / video activity id the app sent ([value] = `activityChallengeId`),
 * checked like `challengeId`. "" when it sent none (absent, null or blank):
 * that call is the zoom call popup's.
 */
function sentActivityChallengeId(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return "";
  }
  const id = requireString(value, "activityChallengeId");
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new HttpsError("invalid-argument", "Bad id.");
  }
  return id;
}

/**
 * Where the [type] ('offer' / 'video') activity [activityId] of set [setId]
 * sits in [sets] (a workshop's `challenges[]`): the first set with that
 * `challengeid` that has a `challenges` array, then the first activity in it
 * with that `challengeid` and type. {setIndex, activityIndex, activity}, or
 * null. The same rule for the live config and the person's copy.
 */
function findActivity(sets, setId, activityId, type) {
  const list = Array.isArray(sets) ? sets : [];
  const setIndex = list.findIndex(
    (set) => set && typeof set === "object" && set.challengeid === setId && Array.isArray(set.challenges)
  );
  if (setIndex < 0) {
    return null;
  }
  const activityIndex = list[setIndex].challenges.findIndex(
    (act) => act && typeof act === "object" && act.challengeid === activityId && act.type === type
  );
  return activityIndex < 0 ? null : { setIndex, activityIndex, activity: list[setIndex].challenges[activityIndex] };
}

/**
 * The live config's say on an offer ([found] by findActivity), before
 * anything is claimed: {message} (its `offermessage`) when "Enable send
 * message" is on and a channel is set up; otherwise {status}: `nooffer`,
 * `disabled` (`sendmessage` is not the bool true) or `notconfigured` (no
 * `offermessage` map, or no channel in it). Nobody is claimed for these, so a
 * tap before the setup is finished still gets the message once it is.
 */
function offerMessageFromConfig(found) {
  if (!found) {
    return { status: "nooffer" };
  }
  if (found.activity.sendmessage !== true) {
    return { status: "disabled" };
  }
  const message = found.activity.offermessage;
  const isMap = !!message && typeof message === "object" && !Array.isArray(message);
  if (!isMap || !Object.values(CALL_POPUP_CHANNELS).some(({ configured }) => configured(message))) {
    return { status: "notconfigured" };
  }
  return { message };
}

/**
 * Marks the [type] ('offer' / 'video') activity [ctx.activityChallengeId] of
 * set [ctx.challengeId] claimed in the person's own copy: `claimed: true` on
 * that activity, inside its set's `challenges[]`, in
 * `participant workshop/{id}.challenges[]`. In a
 * transaction from a fresh read, so two quick taps can't both claim it. Both
 * arrays are written back whole, every other set, activity and key as it
 * was. Returns `claimed` (this tap), `alreadyclaimed`, or `nooffer` /
 * `novideo` (the copy has no such activity — nothing is sent then).
 */
async function claimActivityOnce(ctx, type) {
  return ctx.db.runTransaction(async (tx) => {
    const snap = await tx.get(ctx.participantRef);
    const sets = snap.exists && Array.isArray(snap.get("challenges")) ? snap.get("challenges") : [];
    const found = findActivity(sets, ctx.challengeId, ctx.activityChallengeId, type);
    if (!found) {
      return `no${type}`;
    }
    if (found.activity.claimed === true) {
      return "alreadyclaimed";
    }
    const activities = sets[found.setIndex].challenges.slice();
    activities[found.activityIndex] = { ...found.activity, claimed: true };
    const next = sets.slice();
    next[found.setIndex] = { ...sets[found.setIndex], challenges: activities };
    tx.update(ctx.participantRef, { challenges: next });
    return "claimed";
  });
}

/**
 * The offer path: offer [ctx.activityChallengeId] of set [ctx.challengeId] as
 * the live config [workshop] has it (never the app's word or the person's
 * copy). Not ready (offerMessageFromConfig) → that status, nothing written.
 * Otherwise claimActivityOnce, then the offer's channels on the first
 * tap, sent as "Workshop Offer Message".
 */
async function claimOfferMessage(ctx, workshop) {
  const found = findActivity(workshop.challenges, ctx.challengeId, ctx.activityChallengeId, "offer");
  const config = offerMessageFromConfig(found);
  if (!config.message) {
    return { status: config.status };
  }
  const offerCtx = { ...ctx, message: config.message, kind: OFFER_MESSAGE_KIND };
  const result = { status: await claimActivityOnce(offerCtx, "offer") };
  if (result.status === "claimed") {
    await sendClaimedChannels(offerCtx, result);
  }
  return result;
}

/**
 * The video popup path: [video] is the activity [ctx.activityChallengeId] as
 * the live config has it. The same rules as claimCallPopup: popup off →
 * `notconfigured` and nothing claimed; otherwise claimActivityOnce, then the
 * popup's channels on the first tap, sent as "Workshop Video Popup".
 */
async function claimVideoPopup(ctx, video) {
  const popup = shownPopup(video);
  if (!popup) {
    return { status: "notconfigured" };
  }
  const popupCtx = { ...ctx, message: popup, kind: VIDEO_POPUP_KIND };
  const result = { status: await claimActivityOnce(popupCtx, "video") };
  if (result.status === "claimed") {
    await sendClaimedChannels(popupCtx, result);
  }
  return result;
}

/**
 * The participant tapped the zoom-call recording popup's button, or (with
 * `activityChallengeId`) a video popup's button or an offer whose "Enable send
 * message" is on.
 * Input:  { participantWorkshopId, challengeId, activityChallengeId?, platform? }
 *         — for a video or an offer, `challengeId` is its set's id.
 * Output: { status: "claimed", whatsapp?: ..., email?: ... } on the first tap
 *         (each channel's send status, or "notconfigured"); otherwise
 *         popup: { status: "alreadyclaimed" | "nocall" | "notconfigured" },
 *         video: { status: "alreadyclaimed" | "novideo" | "notconfigured" },
 *         offer: { status: "alreadyclaimed" | "nooffer" | "disabled" | "notconfigured" }.
 */
exports.claimWorkshopCallPopup = onCall({ region: "us-central1" }, async (request) => {
  requireAuth(request);
  const data = request.data || {};
  const participantWorkshopId = requireString(data.participantWorkshopId, "participantWorkshopId");
  const challengeId = requireString(data.challengeId, "challengeId");
  if (!/^[A-Za-z0-9_-]+$/.test(challengeId) || participantWorkshopId.includes("/")) {
    throw new HttpsError("invalid-argument", "Bad id.");
  }
  const activityChallengeId = sentActivityChallengeId(data.activityChallengeId);
  const platform = CALL_POPUP_PLATFORMS.includes(data.platform) ? data.platform : "";

  const db = admin.firestore();
  const participantRef = db.collection("participant workshop").doc(participantWorkshopId);
  const participantSnap = await participantRef.get();
  if (!participantSnap.exists) {
    throw new HttpsError("not-found", "Workshop not found.");
  }
  const participant = participantSnap.data() || {};
  const profileId = String(participant.profileid || "");
  const profile = await getProfileData(profileId);
  if (!callerOwnsProfile(request.auth, profile)) {
    throw new HttpsError("permission-denied", "This is not your workshop.");
  }

  const workshopRef = participant.workshopref;
  const workshopSnap = workshopRef && typeof workshopRef.get === "function" ? await workshopRef.get() : null;
  const workshop = (workshopSnap && workshopSnap.exists && workshopSnap.data()) || {};

  const ctx = { db, participantRef, challengeId, profileId, profile, platform };
  const video = activityChallengeId
    ? findActivity(workshop.challenges, challengeId, activityChallengeId, "video")
    : null;
  let result;
  let target;
  if (video) {
    result = await claimVideoPopup({ ...ctx, activityChallengeId }, video.activity);
    target = `video ${challengeId}/${activityChallengeId}`;
  } else if (activityChallengeId) {
    result = await claimOfferMessage({ ...ctx, activityChallengeId }, workshop);
    target = `offer ${challengeId}/${activityChallengeId}`;
  } else {
    result = await claimCallPopup(ctx, workshop);
    target = `call ${challengeId}`;
  }
  console.log(
    `claimWorkshopCallPopup: profile ${profileId} workshop ${workshopSnap ? workshopSnap.id : "?"} ` +
      `${target} → ${JSON.stringify(result)}`
  );
  return result;
});
exports.callerOwnsProfile = callerOwnsProfile;
exports.callPopupWhatsAppNumber = callPopupWhatsAppNumber;
exports.callPopupWhatsAppParameters = callPopupWhatsAppParameters;
exports.callPopupEmailModel = callPopupEmailModel;
exports.callPopupEmailTemplateReady = callPopupEmailTemplateReady;
exports.callPopupEmailAttachments = callPopupEmailAttachments;

// ── Enrolment email: the template chosen in Settings → Mail template ──────
//
// StarLabs' workshop editor, Settings → Mail template → "Email template", saves
// `workshopsettings/{workshop id}.mail` = { templateid: <email templates doc id>,
// emailData: { <variable>: {type: 'name'|'workshopname'|'workshopurl'} |
// {type: 'static', value} } }. workshopenrolledwatti sends THAT template to each
// person who enrols. No template chosen → no enrolment email (operator
// 2026-12-10, "Send no email"); the old fixed templates and the workshop's
// mailTemplate subject/description/liveCallText are no longer used.

const ENROL_EMAIL_BROADCAST = "Workshop Enrolled";

/**
 * The Postmark TemplateModel from the workshop's saved `emailData`: each
 * variable's source → its value ('name' → the person's name, 'workshopname' →
 * the workshop's title, 'workshopurl' → its link, 'static' → the typed text).
 * An unknown or malformed source is left out. Nested and {{name}}-filled by
 * callPopupEmailModel, so a dotted variable (`person.name`) works as for the
 * popup, and `{{name}}` typed into a static text becomes the person's name.
 */
function enrolmentEmailModel(emailData, values) {
  const data = emailData && typeof emailData === "object" && !Array.isArray(emailData) ? emailData : {};
  const v = values || {};
  const flat = {};
  for (const [variable, source] of Object.entries(data)) {
    const type = source && typeof source === "object" ? source.type : null;
    if (type === "name") {
      flat[variable] = String(v.name ?? "");
    } else if (type === "workshopname") {
      flat[variable] = String(v.workshopname ?? "");
    } else if (type === "workshopurl") {
      flat[variable] = String(v.workshopurl ?? "");
    } else if (type === "static") {
      flat[variable] = String(source.value ?? "");
    }
  }
  return callPopupEmailModel(flat, v.name);
}

/**
 * Queues the enrolment email for one person with the template chosen for the
 * workshop: one `email archive` row, the same shape the zoom popup's email
 * writes (sendCallPopupEmail), which the archive sender sends through Postmark
 * and which it skips for a delivery-held profile. Returns {status, ...}:
 *  - `notchosen`: the workshop has no template chosen → no email;
 *  - `noemail`: the person has no usable email address;
 *  - `failed`: the chosen template is gone, or not active + approved +
 *    validated (callPopupEmailTemplateReady) → no email;
 *  - `queued`: the archive row was written.
 */
async function queueEnrolmentEmail({ db, workshopId, profile, profileId, enrolledId, workshopName, workshopurl }) {
  if (!workshopId || String(workshopId).includes("/")) {
    return { status: "notchosen" };
  }
  const settingsSnap = await db.collection("workshopsettings").doc(String(workshopId)).get();
  const mail = settingsSnap.exists ? (settingsSnap.data() || {}).mail : null;
  const template = String((mail && typeof mail === "object" && mail.templateid) || "").trim();
  if (!template || template.includes("/")) {
    return { status: "notchosen" };
  }
  const email = String((profile && profile.email) || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: "noemail", template };
  }
  const templateSnap = await db.collection("email templates").doc(template).get();
  const templateDoc = (templateSnap.exists && templateSnap.data()) || null;
  if (!templateDoc) {
    return { status: "failed", template, error: "Email template not found." };
  }
  if (!callPopupEmailTemplateReady(templateDoc)) {
    return { status: "failed", template, error: "Email template is not active, approved and validated." };
  }
  const archiveRef = db.collection("email archive").doc();
  await archiveRef.set({
    docid: archiveRef.id,
    body: templateDoc.htmlbody ?? null,
    broadcastname: ENROL_EMAIL_BROADCAST,
    createdby: "automated",
    datamodel: enrolmentEmailModel(mail.emailData, {
      name: profile.name,
      workshopname: workshopName,
      workshopurl,
    }),
    ...callPopupEmailAttachments(templateDoc),
    date: new Date(),
    emailid: [email],
    emailmap: [{ [email]: profileId }],
    fileUrl: "",
    from: workshopEmailFrom(templateDoc),
    notes: "",
    postmarktemplateid: templateDoc.postmarktemplateid || null,
    profileid: [profileId],
    sent: [],
    status: "send",
    servername: templateDoc.servername || null,
    subject: templateDoc.subject ?? null,
    templatedocid: templateDoc.docid || templateSnap.id,
    templateid: templateDoc.templateid || templateDoc.templatealias || null,
    variableoption: "automated",
    type: "workshopenrolled",
    metadata: { workshopid: String(workshopId), enrolledid: enrolledId || null },
  });
  return { status: "queued", template, archiveid: archiveRef.id };
}
exports.enrolmentEmailModel = enrolmentEmailModel;
exports.workshopEmailFrom = workshopEmailFrom;
exports.queueEnrolmentEmail = queueEnrolmentEmail;

// ── EiFlix store installs (marketing KPI dashboard) ───────────────────────
// Once a day, the official store numbers → eiflixinstalls/{yyyy-MM-dd}:
//  • Google Play: the bulk "installs overview" reports Play writes to its bucket
//    (this function's service account has the Play Console account permission
//    "View app information and download bulk reports"). One gzip'd UTF-16 CSV per
//    app per month; Play fills it about 4 days late.
//  • App Store: the daily Sales summary report (App Store Connect API team key
//    "EiFlix store reports", Sales access). Its days are Apple's (Pacific time).
// `installs` = Android new users (Daily User Installs) + iPhone first-time
// downloads, only on a day both stores have reported. Android TV is kept apart
// (`androidtv`) and is not counted in `installs`.
// The first run fills history (Play from Oct 2025, Apple about a year back);
// later runs re-read the recent days plus any day still missing.
// Secrets, set by the owner (never in code):
//   firebase functions:secrets:set APPSTORE_REPORTS_KEY_P8 --data-file AuthKey_<id>.p8
//   firebase functions:secrets:set APPSTORE_REPORTS_KEY_ID | _ISSUER_ID | _VENDOR_NUMBER
const zlib = require("zlib");
const APPSTORE_REPORTS_KEY_P8 = defineSecret("APPSTORE_REPORTS_KEY_P8");
const APPSTORE_REPORTS_KEY_ID = defineSecret("APPSTORE_REPORTS_KEY_ID");
const APPSTORE_REPORTS_ISSUER_ID = defineSecret("APPSTORE_REPORTS_ISSUER_ID");
const APPSTORE_REPORTS_VENDOR_NUMBER = defineSecret("APPSTORE_REPORTS_VENDOR_NUMBER");

const STORE_INSTALLS = {
  collection: "eiflixinstalls",
  playBucket: "pubsite_prod_6364925830162527020",
  playPackages: { android: "com.soe.eiflix", androidtv: "com.soe.eiflixtv" },
  appleAppId: "6775523184",
  historyStart: "2025-10-01", // the first month Play has reports for
  playSettledDays: 6, // Play's month file is complete up to ~4 days ago
  appleRecentDays: 10, // always re-read (late or restated reports)
  appleMaxDays: 360, // Apple keeps daily reports for about a year
  appleSettledDays: 3, // no report for an older day = no downloads that day
  appleConcurrency: 4,
  appleVersions: ["1_1", "1_0"], // Sales SUMMARY report versions, newest first
};
const APPLE_FIRST_TIME_TYPES = ["1", "1F", "1T"];
const APPLE_REDOWNLOAD_TYPES = ["3", "3F", "3T"];
const APPLE_UPDATE_TYPES = ["7", "7F", "7T"];

const storeDay = (date) => date.toISOString().slice(0, 10);
const storeAddDays = (day, n) => storeDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000));

/** A report's text: un-gzips if needed; Play's CSVs are UTF-16 LE. */
function storeReportText(data, encoding) {
  let buf = Buffer.from(data);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  return buf.toString(encoding).replace(/^﻿/, "");
}

/** Play "installs overview" CSV → [{date, newusers, installevents, ...}]. */
function parsePlayInstallsCsv(data) {
  const lines = storeReportText(data, "utf16le").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const cells = (line) => line.split(",").map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
  const head = cells(lines[0]).map((h) => h.toLowerCase());
  const at = (name) => head.indexOf(name.toLowerCase());
  const cols = {
    newusers: at("Daily User Installs"),
    installevents: at("Install events"),
    deviceinstalls: at("Daily Device Installs"),
    useruninstalls: at("Daily User Uninstalls"),
    activedevices: at("Active Device Installs"),
    updateevents: at("Update events"),
    uninstallevents: at("Uninstall events"),
  };
  const iDate = at("Date");
  if (iDate < 0 || cols.newusers < 0) throw new Error(`Play installs report: unexpected columns "${lines[0]}"`);
  const rows = [];
  for (const line of lines.slice(1)) {
    const c = cells(line);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c[iDate] || "")) continue;
    const row = { date: c[iDate] };
    for (const [key, i] of Object.entries(cols)) row[key] = i < 0 ? 0 : Number(c[i]) || 0;
    rows.push(row);
  }
  return rows;
}

/** App Store Sales summary TSV → this app's downloads for the day. */
function parseAppleSalesTsv(data, appId) {
  const ios = { firsttimedownloads: 0, redownloads: 0, updates: 0, bycountry: {} };
  const lines = storeReportText(data, "utf8").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return ios;
  const head = lines[0].split("\t").map((h) => h.trim());
  const iApp = head.indexOf("Apple Identifier");
  const iType = head.indexOf("Product Type Identifier");
  const iUnits = head.indexOf("Units");
  const iCountry = head.indexOf("Country Code");
  if (iApp < 0 || iType < 0 || iUnits < 0) throw new Error(`App Store sales report: unexpected columns "${lines[0]}"`);
  for (const line of lines.slice(1)) {
    const c = line.split("\t").map((x) => x.trim());
    if (c[iApp] !== String(appId)) continue;
    const units = Number(c[iUnits]) || 0;
    if (APPLE_FIRST_TIME_TYPES.includes(c[iType])) {
      ios.firsttimedownloads += units;
      const country = iCountry < 0 ? "" : c[iCountry];
      if (country) ios.bycountry[country] = (ios.bycountry[country] || 0) + units;
    } else if (APPLE_REDOWNLOAD_TYPES.includes(c[iType])) {
      ios.redownloads += units;
    } else if (APPLE_UPDATE_TYPES.includes(c[iType])) {
      ios.updates += units;
    }
  }
  return ios;
}

/** ES256 token for the App Store Connect API (team key), valid 19 minutes. */
function appleReportsToken({ keyP8, keyId, issuerId }, nowMs) {
  const part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const iat = Math.floor(nowMs / 1000);
  const input = `${part({ alg: "ES256", kid: keyId, typ: "JWT" })}.` +
    `${part({ iss: issuerId, iat, exp: iat + 19 * 60, aud: "appstoreconnect-v1" })}`;
  const signature = crypto.sign("sha256", Buffer.from(input), { key: keyP8, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
}

function appleErrorText(data) {
  try {
    const body = JSON.parse(Buffer.from(data).toString("utf8"));
    return (body.errors || []).map((e) => `${e.code}: ${e.title}${e.detail ? ` (${e.detail})` : ""}`).join("; ");
  } catch (_) {
    return "";
  }
}

/** One day's Sales summary report: {day, ios} | {day, none} (404) | {day, error}; 401/403 throw. */
async function fetchAppleSalesDay(day, ctx) {
  for (let attempt = 0; ; attempt += 1) {
    const version = ctx.versions[0];
    const res = await ctx.http.get("https://api.appstoreconnect.apple.com/v1/salesReports", {
      params: {
        "filter[frequency]": "DAILY",
        "filter[reportType]": "SALES",
        "filter[reportSubType]": "SUMMARY",
        "filter[vendorNumber]": ctx.vendor,
        "filter[reportDate]": day,
        "filter[version]": version,
      },
      headers: { Authorization: `Bearer ${ctx.token}`, Accept: "application/a-gzip" },
      responseType: "arraybuffer",
      timeout: 30000,
      validateStatus: () => true,
    });
    if (res.status === 200) return { day, ios: parseAppleSalesTsv(res.data, ctx.appId) };
    const detail = appleErrorText(res.data);
    if (res.status === 404) return { day, none: true };
    if (res.status === 401 || res.status === 403) {
      const e = new Error(`App Store Connect answered ${res.status}: ${detail || "not allowed"}`);
      e.fatal = true;
      throw e;
    }
    if (res.status === 400 && /version/i.test(detail) && attempt < 2) {
      // This report version isn't accepted: use the next one for the rest of the run.
      if (ctx.versions[0] === version && ctx.versions.length > 1) ctx.versions.shift();
      if (ctx.versions[0] !== version) continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      await new Promise((r) => setTimeout(r, ctx.retryMs * (attempt + 1)));
      continue;
    }
    return { day, error: `${res.status} ${detail}`.trim() };
  }
}

/** The Play month files ("YYYYMM") to read: the last two months, plus any month with a settled day still missing. */
function playMonthsToRead(today, existing) {
  const months = [];
  for (let d = STORE_INSTALLS.historyStart; d <= today; d = storeAddDays(d, 1)) {
    const month = d.slice(0, 7).replace("-", "");
    if (months[months.length - 1] !== month) months.push(month);
  }
  const want = new Set(months.slice(-2));
  const settled = storeAddDays(today, -STORE_INSTALLS.playSettledDays);
  for (let d = STORE_INSTALLS.historyStart; d <= settled; d = storeAddDays(d, 1)) {
    if (!(existing.get(d) || {}).android) want.add(d.slice(0, 7).replace("-", ""));
  }
  return months.filter((m) => want.has(m));
}

/** The App Store days to read, newest first: the recent days, plus older days still missing. */
function appleDaysToRead(today, existing) {
  const cfg = STORE_INSTALLS;
  const oldestAllowed = storeAddDays(today, -cfg.appleMaxDays);
  const oldest = oldestAllowed > cfg.historyStart ? oldestAllowed : cfg.historyStart;
  const recentFrom = storeAddDays(today, -cfg.appleRecentDays);
  const days = [];
  for (let d = storeAddDays(today, -1); d >= oldest; d = storeAddDays(d, -1)) {
    if (d >= recentFrom || !(existing.get(d) || {}).ios) days.push(d);
  }
  return days;
}

/** JSON with sorted keys, to tell whether a stored part changed. */
function storeStableJson(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${storeStableJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * One run: reads both stores and writes the changed days. Deps are passed in so
 * tests can use fakes. Throws at the end (after writing) if anything failed.
 */
async function runStoreInstalls({ db, bucket, http, apple, now = new Date(), retryMs = 2000 }) {
  const cfg = STORE_INSTALLS;
  const today = storeDay(now);
  const col = db.collection(cfg.collection);
  const existing = new Map();
  (await col.where("date", ">=", cfg.historyStart).get()).forEach((snap) => existing.set(snap.id, snap.data() || {}));

  const parts = new Map(); // day → { android?, androidtv?, ios? }
  const put = (day, key, value) => {
    if (day < cfg.historyStart || day >= today) return;
    const p = parts.get(day) || {};
    p[key] = value;
    parts.set(day, p);
  };
  const errors = [];
  const play = {};

  // Google Play
  for (const month of playMonthsToRead(today, existing)) {
    for (const [key, pkg] of Object.entries(cfg.playPackages)) {
      const name = `stats/installs/installs_${pkg}_${month}_overview.csv`;
      try {
        const [data] = await bucket.file(name).download();
        const rows = parsePlayInstallsCsv(data);
        for (const { date, ...numbers } of rows) put(date, key, numbers);
        play[`${key} ${month}`] = rows.length;
      } catch (e) {
        if (e && e.code === 404) {
          play[`${key} ${month}`] = "no file";
        } else {
          errors.push(`Play ${name}: ${(e && e.message) || e}`);
        }
      }
    }
  }

  // App Store
  let appleDays = 0;
  const a = apple || {};
  if (!a.keyP8 || !a.keyId || !a.issuerId || !a.vendor) {
    errors.push("App Store: a APPSTORE_REPORTS_* secret is empty");
  } else {
    const days = appleDaysToRead(today, existing);
    appleDays = days.length;
    const ctx = {
      http,
      retryMs,
      vendor: a.vendor,
      appId: cfg.appleAppId,
      versions: [...cfg.appleVersions],
      token: appleReportsToken(a, now.getTime()),
    };
    const settled = storeAddDays(today, -cfg.appleSettledDays);
    let next = 0;
    let fatal = null;
    const results = [];
    const worker = async () => {
      while (!fatal && next < days.length) {
        const day = days[next++];
        try {
          results.push(await fetchAppleSalesDay(day, ctx));
        } catch (e) {
          if (e && e.fatal) fatal = e;
          else results.push({ day, error: (e && e.message) || String(e) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(cfg.appleConcurrency, days.length) }, worker));
    if (fatal) {
      errors.push(fatal.message);
    } else {
      for (const r of results) {
        if (r.ios) put(r.day, "ios", r.ios);
        else if (r.none && r.day <= settled) {
          put(r.day, "ios", { firsttimedownloads: 0, redownloads: 0, updates: 0, bycountry: {}, noreport: true });
        } else if (r.error) errors.push(`App Store ${r.day}: ${r.error}`);
      }
    }
  }

  // Write the days that changed.
  let batch = db.batch();
  let inBatch = 0;
  let written = 0;
  for (const day of [...parts.keys()].sort()) {
    const p = parts.get(day);
    const prev = existing.get(day) || {};
    const android = p.android || prev.android;
    const ios = p.ios || prev.ios;
    const doc = { date: day, ...p };
    if (android && ios) doc.installs = (Number(android.newusers) || 0) + (Number(ios.firsttimedownloads) || 0);
    const changed = Object.keys(doc).some((k) => storeStableJson(doc[k]) !== storeStableJson(prev[k]));
    if (!changed) continue;
    doc.updatedat = FieldValue.serverTimestamp();
    batch.set(col.doc(day), doc, { mergeFields: Object.keys(doc) });
    written += 1;
    inBatch += 1;
    if (inBatch === 400) {
      await batch.commit();
      batch = db.batch();
      inBatch = 0;
    }
  }
  if (inBatch) await batch.commit();

  const summary = { today, play, appleDays, written, errors };
  console.log(`eiflixStoreInstalls: ${JSON.stringify(summary)}`);
  if (errors.length) throw new Error(`eiflixStoreInstalls: ${errors.join(" | ")}`);
  return summary;
}

exports.eiflixStoreInstalls = onSchedule(
  {
    schedule: "30 21 * * *",
    region: "asia-south1",
    timeZone: "Asia/Kolkata",
    timeoutSeconds: 540,
    memory: "512MiB",
    secrets: [APPSTORE_REPORTS_KEY_P8, APPSTORE_REPORTS_KEY_ID, APPSTORE_REPORTS_ISSUER_ID, APPSTORE_REPORTS_VENDOR_NUMBER],
  },
  async () => {
    await runStoreInstalls({
      db: admin.firestore(),
      bucket: admin.storage().bucket(STORE_INSTALLS.playBucket),
      http: axios,
      apple: {
        keyP8: APPSTORE_REPORTS_KEY_P8.value(),
        keyId: APPSTORE_REPORTS_KEY_ID.value().trim(),
        issuerId: APPSTORE_REPORTS_ISSUER_ID.value().trim(),
        vendor: APPSTORE_REPORTS_VENDOR_NUMBER.value().trim(),
      },
    });
  }
);
exports.runStoreInstalls = runStoreInstalls;
exports.parsePlayInstallsCsv = parsePlayInstallsCsv;
exports.parseAppleSalesTsv = parseAppleSalesTsv;
exports.appleReportsToken = appleReportsToken;
exports.playMonthsToRead = playMonthsToRead;
exports.appleDaysToRead = appleDaysToRead;
