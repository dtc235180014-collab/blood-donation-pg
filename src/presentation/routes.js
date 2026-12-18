const express = require('express');
const router = express.Router();
const getDb = require('../dataAccess/db');
const donationService = require('../businessLogic/donationService');

// SSE real-time
let clients = [];
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  clients.push(res);
  req.on('close', () => { clients = clients.filter(c => c !== res); });
});
function notifyAll() {
  clients.forEach(c => c.write(`data: update\n\n`));
}

// Auth
router.post('/auth/register', async (req, res) => {
  const { username, password, role, fullName } = req.body;
  res.json(await donationService.registerAccount(username, password, role, fullName));
});
router.post('/auth/login', async (req, res) => {
  const { username, password, role } = req.body;
  res.json(await donationService.loginAccount(username, password, role));
});
router.get('/users/:id', async (req, res) => {
  res.json((await donationService.getUserById(req.params.id)) || {});
});

// Campaigns & Slots
router.get('/campaigns', async (req, res) => res.json(await donationService.getCampaigns()));
router.post('/campaigns', async (req, res) => {
  const { name, startDate, endDate, description } = req.body;
  const r = await donationService.createCampaign(name, startDate, endDate, description);
  if (r.success) notifyAll();
  res.json(r);
});
router.get('/slots/:campaignId', async (req, res) => {
  const db = await getDb();
  res.json(await db.all('SELECT * FROM time_slots WHERE campaign_id = ? ORDER BY start_time', [req.params.campaignId]));
});
router.get('/registrations/:campaignId', async (req, res) => {
  res.json(await donationService.getCampaignRegistrations(req.params.campaignId));
});

// Register / Reschedule / Cancel
router.post('/register', async (req, res) => {
  const { userId, campaignId, slotId } = req.body;
  const r = await donationService.registerDonation(userId, campaignId, slotId);
  if (r.success) notifyAll();
  res.json(r);
});
router.post('/reschedule', async (req, res) => {
  const { userId, campaignId, newSlotId } = req.body;
  const r = await donationService.rescheduleDonation(userId, campaignId, newSlotId);
  if (r.success) notifyAll();
  res.json(r);
});
router.post('/cancel', async (req, res) => {
  const { userId, campaignId } = req.body;
  const r = await donationService.cancelDonation(userId, campaignId);
  if (r.success) notifyAll();
  res.json(r);
});

// Profile & Health Results
router.post('/profile-requests', async (req, res) => {
  const { userId, fullName, address, phone, email, bloodType } = req.body;
  const r = await donationService.requestProfileUpdate(userId, fullName, address, phone, email, bloodType);
  if (r.success) notifyAll();
  res.json(r);
});
router.get('/health-result/:userId', async (req, res) => {
  const db = await getDb();
  res.json(await db.all(`
    SELECT c.name AS campaign_name, c.start_date, dr.volume_ml, dr.health_note
    FROM donation_results dr
    JOIN registrations r ON dr.registration_id = r.id
    JOIN campaigns c ON r.campaign_id = c.id
    WHERE r.user_id = ?
    ORDER BY dr.id DESC
  `, [req.params.userId]));
});

// Statistics
router.get('/statistics/:campaignId', async (req, res) => {
  res.json(await donationService.getStatistics(req.params.campaignId));
});

module.exports = router;