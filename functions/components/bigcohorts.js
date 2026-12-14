const admin = require("firebase-admin");
const { onSchedule } = require("firebase-functions/v2/scheduler");

// onsschedule execute every day 12:10am 
exports.updateTemporaryCohort = onSchedule( { schedule: "10 00 * * *" , region: "asia-south1", timeZone: "Asia/Kolkata" }, async (context) => {
    
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    console.log('current date : ' , now.toString())
    const cohortsName = [];
    
    try {
      let bulkWriter = admin.firestore().bulkWriter();
      const cohortSnap = await admin
        .firestore()
        .collection("big cohorts")
        .where("isTemporary", "==", true)
        .where("endDate", "<=", admin.firestore.Timestamp.fromDate(now))
        .where("status", "==", "active")
        .get();

      console.log('Cohort count : ' , cohortSnap.docs.length);

      for (const snap of cohortSnap.docs) {
        bulkWriter.update(snap.ref, {
          status: "nonactive",
        });

        cohortsName.push(snap.data()['name'])
      }

      await bulkWriter.close();
      console.log("Successfully updated Cohorts : " , cohortsName.toString());
    } catch (error) {
      console.log(error);
    }
  },
);
