//components imports
const commonService = require("./components/service");
const ticketSystem = require("./components/ticketsystem");
const achievementSystem = require("./components/achievements");
const appointmentSystem = require("./components/appointment");
const atcSystem = require("./components/queue-required-stage-aiatc-creation/ATC");
const bigAssignmentSystem = require("./components/big-assignment");
const bigLevelAggregate = require("./components/big-level-aggregate");
const clientIssueSystem = require("./components/clientissue");
const communication = require("./components/communication")
const contentSystem = require("./components/content");
const eiflixTierSystem = require("./components/eiflix-tier");
const exportsAndAlerts = require("./components/exports-alerts")
const interimReportSystem = require("./components/interimreport");
const participantMetaDataSystem = require("./components/participantmetadata");
const participantModeSystem = require("./components/participantmode");
const segmentLists = require("./components/segmentlists");
const participantProductSystem = require("./components/participantproduct");
const bulkProductJobSystem = require("./components/bulkproductjobs");
const queueSystem = require("./components/queuesystem");
const salescrmUpdates = require("./components/salescrm-updates")
const crmParticipantSnapshot = require("./components/crm-participant-snapshot")
const userRegistration = require("./components/user_registration")
const eiflixAffiliateCrm = require("./components/eiflix-affiliate-crm")
const wishlist = require("./components/wishlist")
const watsonUpdates = require("./components/watson-updates")
const participant360 = require("./components/participant360/index")   // read-only participant lookup tools (16) — HTTP + agent registry
const openViduSystem = require("./components/openVidu")
const livekitCloudSystem = require("./components/livekitCloud")
const AWS_endpont = require("./components/AWS_endpoint")
const OCI_endpoint = require("./components/OCI_endpoint")
const workshop = require("./components/workshop")
const runpodLLMRunning = require("./components/pod-execution-pipeline/runpod_ai")
const queue_atc_generation = require("./components/queue-required-stage-aiatc-creation/queue_atc_generation")
const podWorker = require("./components/pod-execution-pipeline/pod_worker")
const seAtcUsage = require("./queue-aiatc-generation-pipeline/se_atc_usage")
const atcOnDemand = require("./components/queue-required-stage-aiatc-creation/atc_ondemand")
const seLiveTranscribe = require("./components/se_live_transcribe")
const mediaSignedUrl = require("./components/media_signed_url")

// Ticket System
exports.TicketCreatedSlackNotification = ticketSystem.TicketCreatedSlackNotification; // w - "tickets/{ticketId}"
exports.onTicketChanged = ticketSystem.onTicketChanged; //ticket notification

//Achievements
// no deployment needs validation
// exports.likeNotification = achievementSystem.likeNotification // c - '/Achievements/posts/postcollection/{postid}/likes/{id}'
// exports.commentNotification = achievementSystem.commentNotification // c - '/Achievements/posts/postcollection/{postid}/comments/{id}'
// exports.comment_likes_Notification = achievementSystem.comment_likes_Notification // c - '/Achievements/posts/postcollection/{postid}/comments/{commentid}/commentlikes/{id}'
exports.onBreakthroughsPosted = achievementSystem.onBreakthroughsPosted

//Appointments
exports.requestScheduling = appointmentSystem.requestScheduling // on request just sends slack message
exports.resentAppointmentEmail = appointmentSystem.resentAppointmentEmail // on request
exports.computeSlot = appointmentSystem.computeSlot // c - "/availability/{docid}"
exports.appointmentbooked = appointmentSystem.appointmentbooked // c - "/appointments/{docid}"
exports.appointmentcancelled = appointmentSystem.appointmentcancelled // u - "/appointments/{docid}"
exports.requestApptCancel = appointmentSystem.requestApptCancel // on request
exports.deliveryhoursCreate = appointmentSystem.deliveryhoursCreate // u - '/deliverytime/{id}'
exports.availabilityScheduler = appointmentSystem.availabilityScheduler // schedule "00 00 * * *"
exports.profileAvailability = appointmentSystem.profileAvailability // on request
exports.approveOfftime = appointmentSystem.approveOfftime // on request
exports.appointmentremainder = appointmentSystem.appointmentremainder // schedule "every 5 minutes"
// exports.appointmentLinkRegenarate = appointmentSystem.appointmentLinkRegenarate

//ATC
exports.procedureOnWrite = atcSystem.procedureOnWrite // w - "/atc_alpha/{atc_id}/corrections/{adjustmentid}/procedures/{procedureid}"
exports.validateATCtoAlpha = atcSystem.validateATCtoAlpha // u - "atc_to_validate/{id}"
exports.updateAuthorUIDInAtcAlpha = atcSystem.updateAuthorUIDInAtcAlpha // w - "atc_alpha/{atcalphaid}"
// REMOVED (2026-07-01 scope-down): rubrics scoring (S3) — onAtcAlphaCreate +
// processAtcAlphaDoc were deleted from ATC.js entirely, not just unwired. Restore
// from backup/s2-s3-code-removed-2026-07-01T12-42-21Z/ATC.js.pre-removal if needed.

//big-assignments
exports.createBigParticipantAssignment = bigAssignmentSystem.createBigParticipantAssignment // c - "big assignment/{docid}"
exports.onUpdateBigAssignment = bigAssignmentSystem.onUpdateBigAssignment // u - "big assignment/{docid}"
exports.updateBigParticipantsAssignment = bigAssignmentSystem.updateBigParticipantsAssignment // w - "big participants assignments/{docid}"
exports.bigAssignmentParticipantConfirmation = bigAssignmentSystem.bigAssignmentParticipantConfirmation // http - from wati message

//big-level-aggregate
exports.bigLevelProfileReset = bigLevelAggregate.bigLevelProfileReset // http - from big aggragate screen
exports.aggregateBigLevelFromActivityLog = bigLevelAggregate.aggregateBigLevelFromActivityLog // c - "queue activity log/{docid}"

//client issue system
exports.ticketfromwebsite = clientIssueSystem.ticketfromwebsite // onRequest
exports.ticketMsgNotification = clientIssueSystem.ticketMsgNotification // c - '/clientissue/{docid}/messages/{messageid}'
exports.slackCustomerSupport = clientIssueSystem.slackCustomerSupport // w - "clientissue/{id}"
exports.ticketCreated = clientIssueSystem.ticketCreated // c - "clientissue/{id}"
exports.ticketCreatedV2 = clientIssueSystem.ticketCreatedV2 // c - "clientissue/{id}"
exports.autoCloseTickets = clientIssueSystem.autoCloseTickets
exports.dashboardcustomersupport = clientIssueSystem.dashboardcustomersupport // w - "clientissue/{id}"
exports.slackDigest = clientIssueSystem.slackDigest // scheduler - 11.30AM and 6.30PM

// Negligence rating + CS coaching functions were EXTRACTED to the customer-support
// repo and now deploy from there (project starlabs-test, codebase "cs-coaching").
// Do NOT re-add the coaching exports here — they would collide with that codebase.
// The original ticketing functions above (ticketfromwebsite … dashboardcustomersupport) stay here.

//communication
exports.notifyMobileApp = communication.notifyMobileApp // c - "/notificationrecord/{id}"
exports.SupportDeskToSlack = communication.SupportDeskToSlack // c - '/supportdesk/{docid}/messages/{messageid}'
// exports.emailArchiveTriggerOnWrite = communication.emailArchiveTriggerOnWrite // w - "email archive/{docid}"
exports.watiResponseCapture = communication.watiResponseCapture // onrequest
exports.myOperatorCalls = communication.myOperatorCalls // onrequest
exports.createPostMarkEmailTemplate = communication.createPostMarkEmailTemplate // u - 'email templates/{docid}',
exports.sendBatchEmailTest = communication.sendBatchEmailTest // On Create 'email Archive/{docid}'
exports.sendBatchEmail = communication.sendBatchEmail // On Request
exports.postmarkResponseCapture = communication.postmarkResponseCapture // on request
// exports.sendValidationMail = communication.sendValidationMail; // onRequest
exports.sendWhatsAppBroadcastCreated = communication.sendWhatsAppBroadcastCreated // c - 'wati archive/{docid}'
exports.sendWhatsAppBroadcast = communication.sendWhatsAppBroadcast // c - 'On Request'
// exports.slackLoginEvent = communication.slackLoginEvent // c - "loginlog/{docid}"
// exports.createTwilioWhatsAppTemplate = communication.createTwilioWhatsAppTemplate // c - 'twilio_templates/{docid}'

//contentSystem
exports.communityPostHLS = contentSystem.communityPostHLS // w - '/community post/{id}'
exports.videoAskHLS = contentSystem.videoAskHLS // c - '/participantvideoask/{id}'
exports.buffermixToRecommendedPlaylist = contentSystem.buffermixToRecommendedPlaylist // c - "buffermix archive/{docid}"
exports.ConvertUrltoHLS = contentSystem.ConvertUrltoHLS // w - '/episodes/{id}'
exports.UnconvertedUrltoHLS = contentSystem.UnconvertedUrltoHLS // schedule 'every 6 hours'
exports.generalContentUpdate = contentSystem.generalContentUpdate
exports.uploadContentToPublitio = contentSystem.uploadContentToPublitio

//eiflix tier
exports.totalparticipant_tierupdate = eiflixTierSystem.totalparticipant_tierupdate // w - "/tier access config/{docid}"

// exports & alerts
if (commonService.production) {
  exports.scheduledFirestoreExport = exportsAndAlerts.scheduledFirestoreExport // schedule "every 12 hours"
}
exports.slackBudgetAlert = exportsAndAlerts.slackBudgetAlert // onMessagePublished "Launch-Your-Legacy-budget-alert-slack"
exports.dailyFirestoreAuditAnalysis = exportsAndAlerts.dailyFirestoreAuditAnalysis // Everyday firestore read & write count
// 
//interim report
exports.slackLoveLetter = interimReportSystem.slackLoveLetter // c - "/love letter/{docid}"
exports.slackAskAH = interimReportSystem.slackAskAH //  c - "/ask AH/{docid}"
exports.ATCevolutionProgress = interimReportSystem.ATCevolutionProgress

//participant metadata
exports.profiledata_to_participantmetadata = participantMetaDataSystem.profiledata_to_participantmetadata // w - profile_data
exports.RecommendedPlaylistTrigger_to_pmd = participantMetaDataSystem.RecommendedPlaylistTrigger_to_pmd // c - "recommended mix playlist/{docid}"
// exports.QueueEventUpdate_to_pmd = participantMetaDataSystem.QueueEventUpdate_to_pmd // w - '/queue_token/{id}'
exports.purchaselabel_to_pmd = participantMetaDataSystem.purchaselabel_to_pmd // w - 'journeyproductpurchase/{docid}'
exports.journey_to_pmd = participantMetaDataSystem.journey_to_pmd // w - 'participantjourneyproduct/{docid}'
exports.productsdata_to_pmd = participantMetaDataSystem.productsdata_to_pmd // w - 'participantsproduct/{docid}'
exports.eventparticipationdata_to_pmd = participantMetaDataSystem.eventparticipationdata_to_pmd // w - "event participation request/{docid}"
exports.atcdata_to_pmd = participantMetaDataSystem.atcdata_to_pmd // w - "atc_apha/{docid}"
exports.participantAELData_to_pmd = participantMetaDataSystem.participantAELData_to_pmd // w - "/participant AEL/{docid}"
exports.participantsely_to_pmd = participantMetaDataSystem.participantsely_to_pmd // w - "/participants ely/{docid}"
exports.bigAggregateLevelUpdate_to_pmd = participantMetaDataSystem.bigAggregateLevelUpdate_to_pmd // w - "/big aggregate level/{docid}"
exports.subscriptionend_JourneystatusUpdate = participantMetaDataSystem.subscriptionend_JourneystatusUpdate // Check subscription ended
exports.updateFaceVectors = participantMetaDataSystem.updateFaceVectors // w - "profile_data/{profileId}" -> face_detection vectors

//participant mode 
exports.calculateParticipantMode = participantModeSystem.calculateParticipantMode // w - '/participantsproduct/{id}'
exports.productNextModeUpdate = participantModeSystem.productNextModeUpdate // schedule func "05 00 * * *"
// exports.installationEventMode = participantModeSystem.installationEventMode // schedule func "00 00 * * *"
// exports.eventMode = participantModeSystem.eventMode // schedule func "00 00 * * *"
// exports.IntegrationModeEvent = participantModeSystem.IntegrationModeEvent // schedule func "00 00 * * *"
// exports.priorityMode = participantModeSystem.priorityMode // schedule func "00 00 * * *"
// exports.performanceMode = participantModeSystem.performanceMode // schedule func "00 00 * * *"
// exports.extendedPerformanceMode = participantModeSystem.extendedPerformanceMode // schedule func "00 00 * * *"
// exports.afterextendedPerformanceMode = participantModeSystem.afterextendedPerformanceMode // schedule func "00 00 * * *"
// exports.priorityPreparationMode = participantModeSystem.priorityPreparationMode // schedule func 'every 24 hours'
// exports.queuePreparationMode = participantModeSystem.queuePreparationMode // schedule func 'every 24 hours'
// exports.eventPreparationMode = participantModeSystem.eventPreparationMode // schedule func 'every 24 hours'
exports.onEventApprovalProductMode = participantModeSystem.onEventApprovalProductMode // w - "event participation request/{docid}"

//participant product
exports.participantsproductinitiated = participantProductSystem.participantsproductinitiated // w - '/participantsproduct/{id}'
exports.startParticipantNextDeliverySequence = participantProductSystem.startParticipantNextDeliverySequence // u - "deliverables/{id}"
exports.participantJourneyproductSocialcommitupdate = participantProductSystem.participantJourneyproductSocialcommitupdate // on request

//bulk add products queue
exports.processBulkProductJobs = bulkProductJobSystem.processBulkProductJobs // w - "bulkProductJobs/{docid}"

//queue system
// exports.queueStage = queueSystem.queueStage // w - "queue_token/{id}"
exports.onQueueStageChange = queueSystem.onQueueStageChange // w - "queue_token/{id}"
exports.biginvitationAccepted = queueSystem.biginvitationAccepted // u - "biginvitation/{id}"
exports.studioZoomLink = queueSystem.studioZoomLink // c - "live assignment/{id}"
exports.studioZoomLinkDeactivate = queueSystem.studioZoomLinkDeactivate // u - "live assignment/{id}"
exports.studioZoomLinkRegenerate = queueSystem.studioZoomLinkRegenerate // on request
exports.clearParticipantReady = queueSystem.clearParticipantReady // onRequest — sendBeacon lobby-leave
// exports.watiQueueWelcomeNotification = queueSystem.watiQueueWelcomeNotification // w - "/queue_token/{queuetokenid}"
exports.queueParticipantPositionUpdate = queueSystem.queueParticipantPositionUpdate // c - "queue stage log/{queueStageLogId}"
exports.particpantFormSubmit_SlackIntegration = queueSystem.particpantFormSubmit_SlackIntegration // c - "formsByClient/{id}" 
exports.inviteToStudio = queueSystem.inviteToStudio // c - "studioinvitation/{docid}"
exports.onQueueTokenCreateUpdateProductMode = queueSystem.onQueueTokenCreateUpdateProductMode // c -"queue_token/{docid}"
exports.onQueueDateChange = queueSystem.onQueueDateChange // u - "queue generation/{docid}"
exports.onEventDateChange = queueSystem.onEventDateChange // u - "event collection/{docid}"
exports.zoomActivitylog = queueSystem.zoomActivitylog // onrequest — includes inline recording.transcript_completed handling (handleRecordingTranscriptCompleted)
exports.bulkReadyInvitation = queueSystem.bulkReadyInvitation // c - "bulk invitation/{docid}"
exports.invitationAccepted = queueSystem.invitationAccepted // u - "studioinvitation/{docid}"
exports.queueavtest = queueSystem.queueavtest //  c - "queue avtest/{docid}"
exports.CreateQueueActivityLogV2 = queueSystem.CreateQueueActivityLogV2 // u - "live assignment/{docid}"
exports.queueParticipantTransfer = queueSystem.queueParticipantTransfer // c - "queue participant transfer/{docid}"

//salescrm - updates
exports.salesCRMConvertedLeads = salescrmUpdates.salesCRMConvertedLeads // on request
exports.updateJourneyDataToSalesCRM = salescrmUpdates.updateJourneyDataToSalesCRM // w - 'journey/{journeyid}'
exports.updateProductDataToSalesCRM = salescrmUpdates.updateProductDataToSalesCRM //w - 'products/{id}'
exports.updatePackageDesignDataToSalesCRM = salescrmUpdates.updatePackageDesignDataToSalesCRM // w - 'package design/{packagedesignid}'
exports.updateJourneyProductDataToSalesCRM = salescrmUpdates.updateJourneyProductDataToSalesCRM // w - 'journey-to-product/{id}'
exports.salesCaptureSlackIntegration = salescrmUpdates.salesCaptureSlackIntegration // onrequest
exports.sendSlackNotificationSaleRejection = salescrmUpdates.sendSlackNotificationSaleRejection // u - 'salesleads/{id}'
exports.salesCRMProfilestatus = salescrmUpdates.salesCRMProfilestatus // on request
exports.crmParticipantSnapshot = crmParticipantSnapshot.crmParticipantSnapshot // on request — SalesCRM webhook (rep login token from the CRM web app, or x-webhook-secret): products, mode, open tickets

//user registration
exports.createProfile_registeredUser = userRegistration.createProfile_registeredUser // c - "user_data/{docid}"

//wishlist
exports.evolutionFamilyWishlistOnWrite = wishlist.evolutionFamilyWishlistOnWrite // w - "/evolutionwishlistlog/{docid}"

// Watson
exports.dashboardPaymentplanWatsonRequest = watsonUpdates.dashboardPaymentplanWatsonRequest
exports.watsonEventParticipation = watsonUpdates.watsonEventParticipation
exports.syncETicketEligibility = watsonUpdates.syncETicketEligibility

// Chat
exports.ChatxNotification = communication.ChatxNotification
//workshop
//workshop New User Login
exports.sendEmailOTPNewUsers = userRegistration.sendEmailOTPNewUsers
exports.verifyEmailOTPNewUsers = userRegistration.verifyEmailOTPNewUsers
exports.resendEmailOTPNewUsers = userRegistration.resendEmailOTPNewUsers
exports.newuserjoinedslackintegration = userRegistration.newuserjoinedslackintegration
// A&H affiliate sign-ups + their workshop payments -> SalesCRM funnelpurchases (POST /v1/purchases, key SALESCRM_EIFLIX_KEY, switch classify/eiflixcrm)
exports.eiflixAffiliateSignupToCrm = eiflixAffiliateCrm.eiflixAffiliateSignupToCrm // c - "new_user_data/{docid}" (only when affiliatecode is set)
exports.eiflixAffiliatePaymentToCrm = eiflixAffiliateCrm.eiflixAffiliatePaymentToCrm // c - "workshoppaymentlog/{paymentid}" (only an affiliate sign-up's payment)
exports.createTvLoginRequest = workshop.createTvLoginRequest
exports.approveTvLogin       = workshop.approveTvLogin
exports.redeemTvLogin        = workshop.redeemTvLogin
exports.createTvCastGrant        = workshop.createTvCastGrant


//workshop Q&A
exports.workshopQandA = communication.workshopQandA
exports.workshopFormsSubmission = communication.workshopFormsSubmission
exports.workshopAssignment = communication.workshopAssignment
//workshop payment
exports.createWorkshopPaymentOrder = workshop.createWorkshopPaymentOrder
exports.verifyWorkshopPayment      = workshop.verifyWorkshopPayment
// On-demand recovery for a payment captured on Razorpay but not settled here
// (e.g. the browser died right after checkout). The background safety-net sweep
// (`runWorkshopPaymentReconcile`) is NOT its own scheduled function — it is
// invoked from the existing every-5-minutes `appointmentremainder` schedule.
exports.reconcileWorkshopPayment   = workshop.reconcileWorkshopPayment
//workshop communication
exports.workshopenrolledwatti = workshop.workshopenrolledwatti
exports.claimWorkshopCallPopup = workshop.claimWorkshopCallPopup // onCall - zoom call recording popup button: WhatsApp once per person
exports.eiflixStoreInstalls = workshop.eiflixStoreInstalls // schedule 21:30 IST - Play + App Store installs -> eiflixinstalls/{yyyy-MM-dd}
exports.workshopprogressmessage = communication.workshopprogressmessage
exports.workshopconfiguration = workshop.workshopconfiguration
exports.workshopautocommunicationschedule = workshop.workshopautocommunicationschedule
exports.eiflixadscommunicationschedule = workshop.eiflixadscommunicationschedule
exports.newuseraicall = workshop.newuseraicall
exports.discoverpagelog = workshop.discoverpagelog
exports.eiflixtouchpointslack = workshop.eiflixtouchpointslack // c - "eiflixtouchpoints/{docid}" -> Slack (Hot Leads "Send to Slack")

//tvlogin
exports.authorizeTvDevice = workshop.authorizeTvDevice


//workshop payment razorpay
// exports.createRazorpayOrder = workshop.createRazorpayOrder
// exports.verifyRazorpayPayment = workshop.verifyRazorpayPayment

//product enquiry
exports.productenquiryfromeiflix = communication.productenquiryfromeiflix

// OpenVidu
exports.createOpenViduToken = openViduSystem.createOpenViduToken
exports.openViduStartRecording = openViduSystem.openViduStartRecording
exports.openViduStopRecording = openViduSystem.openViduStopRecording
exports.onEventOpenVidu = openViduSystem.onEventOpenVidu
exports.onEventOci = openViduSystem.onEventOci // OCI cluster webhook (OCI-signed; twin of onEventOpenVidu)
exports.openViduCloseRoom = openViduSystem.openViduCloseRoom
exports.muteParticipant = openViduSystem.muteParticipant
exports.kickParticipant = openViduSystem.kickParticipant
// flushOpenviduCallQuality removed 2026-08-14 (no callers) — archived in components/depreciated.js

// LiveKit Cloud + Krisp variant (managed — no autoscaling). Same Firestore workflow.
exports.createLivekitCloudToken = livekitCloudSystem.createLivekitCloudToken
exports.livekitCloudStartRecording = livekitCloudSystem.livekitCloudStartRecording
exports.livekitCloudStopRecording = livekitCloudSystem.livekitCloudStopRecording
exports.livekitCloudCloseRoom = livekitCloudSystem.livekitCloudCloseRoom
exports.livekitCloudMuteParticipant = livekitCloudSystem.livekitCloudMuteParticipant
exports.livekitCloudKickParticipant = livekitCloudSystem.livekitCloudKickParticipant
exports.onEventLivekitCloud = livekitCloudSystem.onEventLivekitCloud

// AWS (self-hosted OpenVidu infrastructure — capacity/scaling, node lifecycle, state webhook)
exports.getSignedUrlAWS = AWS_endpont.getSignedUrlAWS
exports.CheckMasternodeStatus = AWS_endpont.CheckMasternodeStatus
exports.awsEventWebhook = AWS_endpont.awsEventWebhook
exports.startMasterNodeHTTP = AWS_endpont.startMasterNodeHTTP
exports.stopMasterNodeHTTP = AWS_endpont.stopMasterNodeHTTP
exports.scaleMediaNodes = AWS_endpont.scaleMediaNodes

// OCI (self-hosted OpenVidu Elastic on Oracle Cloud)
exports.getSignedUrlOci = OCI_endpoint.getSignedUrlOci
exports.CheckOciNodeStatus = OCI_endpoint.CheckOciNodeStatus
exports.startOciMasterHTTP = OCI_endpoint.startOciMasterHTTP
exports.stopOciMasterHTTP = OCI_endpoint.stopOciMasterHTTP
exports.scaleOciMediaNodes = OCI_endpoint.scaleOciMediaNodes
exports.ociEventWebhook = OCI_endpoint.ociEventWebhook

//live changework
exports.livechangeworkadjustment = achievementSystem.livechangeworkadjustment

//runpod ai — ATC batch pipeline (external vLLM controller path)
exports.atcJobWatchdog = runpodLLMRunning.atcJobWatchdog // schedule "every 10 minutes" — requeue stuck jobs
exports.atcPodLifecycle = podWorker.atcPodLifecycle // schedule "every 2 minutes" — launch gate + LOADING→READY→drain
exports.podWorkerUpdate = podWorker.podWorkerUpdate // onRequest — drain "drained" + ready/unhealthy pushes
// LEGACY — the external controller path (launchPod/getPodBearer/terminatePod + Cloud Run drain Job)
// replaces the in-pod self-loop and RunPod-direct create/terminate. Kept in components/pod-execution-pipeline/runpod_ai.js
// for rollback only; NOT deployed. Re-enable to fall back to the self-loop pod worker.
// exports.run_jobrequest = runpodLLMRunning.run_jobrequest
// exports.getJobRequest = runpodLLMRunning.getJobRequest
// exports.submitJobResult = runpodLLMRunning.submitJobResult
// exports.terminatePod = runpodLLMRunning.terminatePod
// exports.atcPodScheduler = runpodLLMRunning.atcPodScheduler

//queue_atc_generation
exports.onQueueAtcGenerationCreate = queue_atc_generation.onQueueAtcGenerationCreate // S1 generation — STAYS
// on-demand dashboard actions (callable, Firebase-Auth gated)
exports.regenerateAtcDoc = atcOnDemand.regenerateAtcDoc // onCall — re-resolve a dataincomplete doc → pending when complete
exports.rebuildAtcPrompt = atcOnDemand.rebuildAtcPrompt // onCall — rebuild prompt from existing stagedata (pending doc)
// REMOVED (2026-07-01 scope-down): checkpoint report (S2) + rubrics verdict (S3).
// onQueueAtcGenerationUpdate, processCheckpointVerificationDoc, extractAndSaveOverallVerdict,
// and the vice-versa rubrics bridge (maybeTriggerRubricsFromGeneration) were deleted from
// queue_atc_generation.js entirely, not just unwired. Nothing the pod loop / usage rollup
// depends on. Restore from backup/s2-s3-code-removed-2026-07-01T12-42-21Z/ if needed.

//queue-aiatc-generation-pipeline — usage dashboard rollup
exports.seAtcUsageRollup = seAtcUsage.seAtcUsageRollup // schedule "0 1 * * *" Asia/Kolkata — daily usage rollup

//scope-enhancement live transcription — Firestore trigger submits to RunPod serverless; HTTP callback writes result back
exports.seLiveTranscribeSubmit   = seLiveTranscribe.seLiveTranscribeSubmit    // w - "live assignment/{id}"
exports.seLiveTranscribeCallback = seLiveTranscribe.seLiveTranscribeCallback  // onRequest — RunPod webhook


// participant-360 — read-only participant lookup tools (purchase, finance, activeProduct, forms, appointment, queue, events,
// communication, recommendation, content, mode, roles, videoAsk, evolutionMapping, systemBilling, profileAuthentication).
// GET /participant360/{tool}/{participantid} · Bearer ID token · admin|ah|developer · never touches firestore-atc.
exports.participant360 = participant360.participant360 // onRequest — see components/participant360/index.js

//storage hardening — short-lived V4 signed read URLs in place of never-expiring download tokens
exports.getMediaUrls = mediaSignedUrl.getMediaUrls // onCall — {refs} → signed URLs, auth-gated; fenced to avatars + the ATC notes prefixes (see docs/journals/2026-11-12-getmediaurls-atc-signed-urls.md)

//Segment Board lists (segmentboardlist) that follow the participants by themselves
exports.segmentListsOnParticipant = segmentLists.segmentListsOnParticipant // w - "participant metadata/{profileid}" — re-checks that one person
exports.segmentListsNightly = segmentLists.segmentListsNightly // schedule "30 00 * * *" Asia/Kolkata — re-checks everyone (birthdays, anything missed)

// communication planner
exports.communicationPlannerSchedule = communication.communicationPlannerSchedule // onSchedule every 1 minute — sends planner items when due (2-hour catch-up); needs @starlabs/audience-engine
