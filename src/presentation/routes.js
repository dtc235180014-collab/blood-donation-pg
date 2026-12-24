const express = require('express');
const router = express.Router();
const getDb = require('../dataAccess/db');
const donationService = require('../businessLogic/donationService');
const { sendEmail } = require('../businessLogic/emailService');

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

// Users (Admin danh sách sinh viên + Tìm kiếm/Lọc nhóm máu bao gồm Rh + Xóa)
router.get('/users', async (req, res) => {
  const db = await getDb();
  const { search = '', q = '', bloodType = '' } = req.query;
  const keyword = (search || q).trim();
  const bt = bloodType.trim();

  let sql = `SELECT id, username, role, student_code, full_name, address, phone, email, blood_type, last_donation_date FROM users WHERE role = 'STUDENT'`;
  const params = [];

  if (keyword) {
    sql += ` AND (LOWER(full_name) LIKE ? OR LOWER(student_code) LIKE ? OR LOWER(username) LIKE ?)`;
    const kw = `%${keyword.toLowerCase()}%`;
    params.push(kw, kw, kw);
  }
  if (bt) {
    if (['A', 'B', 'O', 'AB'].includes(bt)) {
      sql += ` AND (blood_type = ? OR blood_type = ? OR blood_type = ?)`;
      params.push(bt, `${bt}+`, `${bt}-`);
    } else {
      sql += ` AND blood_type = ?`;
      params.push(bt);
    }
  }
  sql += ` ORDER BY id DESC`;

  res.json(await db.all(sql, params));
});

router.get('/users/:id', async (req, res) => {
  res.json((await donationService.getUserById(req.params.id)) || {});
});

router.delete('/users/:id', async (req, res) => {
  const db = await getDb();
  await db.run('DELETE FROM users WHERE id = ?', [req.params.id]);
  notifyAll();
  res.json({ success: true, message: 'Đã xóa sinh viên' });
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

async function handleCreateSlot(req, res) {
  const db = await getDb();
  const campaignId = req.body.campaignId ?? req.body.campaign_id;
  const startTime = req.body.startTime ?? req.body.start_time;
  const endTime = req.body.endTime ?? req.body.end_time;
  const maxCapacity = req.body.maxCapacity ?? req.body.max_capacity ?? req.body.capacity;

  await db.run(
    'INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, ?, ?, ?, 0)',
    [campaignId, startTime, endTime, maxCapacity]
  );
  notifyAll();
  res.json({ success: true, message: 'Đã thêm ca hiến máu' });
}
router.post('/slots', handleCreateSlot);
router.post('/coordinator/slots', handleCreateSlot);

async function handleUpdateSlot(req, res) {
  const db = await getDb();
  const startTime = req.body.startTime ?? req.body.start_time;
  const endTime = req.body.endTime ?? req.body.end_time;
  const maxCapacity = req.body.maxCapacity ?? req.body.max_capacity ?? req.body.capacity;

  await db.run(
    'UPDATE time_slots SET start_time = ?, end_time = ?, max_capacity = ? WHERE id = ?',
    [startTime, endTime, maxCapacity, req.params.id]
  );
  notifyAll();
  res.json({ success: true, message: 'Đã cập nhật ca hiến máu' });
}
router.put('/slots/:id', handleUpdateSlot);
router.put('/coordinator/slots/:id', handleUpdateSlot);

async function handleDeleteSlot(req, res) {
  const db = await getDb();
  await db.run('DELETE FROM time_slots WHERE id = ?', [req.params.id]);
  notifyAll();
  res.json({ success: true, message: 'Đã xóa ca hiến máu' });
}
router.delete('/slots/:id', handleDeleteSlot);
router.delete('/coordinator/slots/:id', handleDeleteSlot);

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

// Attendance & Results (Hỗ trợ cả 2 đường dẫn /attendance và /registrations/:id/attendance)
async function handleAttendance(req, res, registrationId) {
  const db = await getDb();
  const { attendanceStatus, status, volumeMl = 350, healthNote = '' } = req.body;
  const finalStatus = attendanceStatus || status || 'ATTENDED';

  await db.run('UPDATE registrations SET attendance_status = ? WHERE id = ?', [finalStatus, registrationId]);

  if (finalStatus === 'ATTENDED') {
    const existing = await db.get('SELECT id FROM donation_results WHERE registration_id = ?', [registrationId]);
    if (existing) {
      await db.run('UPDATE donation_results SET volume_ml = ?, health_note = ? WHERE registration_id = ?', [volumeMl, healthNote, registrationId]);
    } else {
      await db.run('INSERT INTO donation_results (registration_id, volume_ml, health_note) VALUES (?, ?, ?)', [registrationId, volumeMl, healthNote]);
    }
    const reg = await db.get('SELECT user_id FROM registrations WHERE id = ?', [registrationId]);
    if (reg) {
      const today = new Date().toISOString().slice(0, 10);
      await db.run('UPDATE users SET last_donation_date = ? WHERE id = ?', [today, reg.user_id]);
    }
  }
  notifyAll();
  res.json({ success: true, message: 'Đã cập nhật điểm danh' });
}

router.post('/attendance', (req, res) => handleAttendance(req, res, req.body.registrationId));
router.post('/registrations/:id/attendance', (req, res) => handleAttendance(req, res, req.params.id));

// Profile Requests (Hỗ trợ cả /profile-requests và /profile-requests/pending)
async function getPendingProfileRequests(req, res) {
  const db = await getDb();
  res.json(await db.all(`
    SELECT pr.*, u.username, u.student_code
    FROM profile_update_requests pr
    JOIN users u ON pr.user_id = u.id
    WHERE pr.status = 'PENDING'
    ORDER BY pr.id DESC
  `));
}
router.get('/profile-requests', getPendingProfileRequests);
router.get('/profile-requests/pending', getPendingProfileRequests);

router.post('/profile-requests', async (req, res) => {
  const { userId, fullName, address, phone, email, bloodType } = req.body;
  const r = await donationService.requestProfileUpdate(userId, fullName, address, phone, email, bloodType);
  if (r.success) notifyAll();
  res.json(r);
});

// Duyệt hoặc từ chối yêu cầu cập nhật hồ sơ
async function handleReviewProfileRequest(req, res) {
  const db = await getDb();
  const id = req.params.id;
  const { approve, approved, action, status } = req.body;

  const isApprove =
    approve === true ||
    approve === 'true' ||
    approved === true ||
    approved === 'true' ||
    action === 'APPROVE' ||
    action === 'approve' ||
    status === 'APPROVED';

  const reqRow = await db.get('SELECT * FROM profile_update_requests WHERE id = ?', [id]);
  if (!reqRow) return res.json({ success: false, message: 'Không tìm thấy yêu cầu' });

  if (isApprove) {
    await db.run(
      `UPDATE users
       SET full_name = COALESCE(?, full_name),
           address = COALESCE(?, address),
           phone = COALESCE(?, phone),
           email = COALESCE(?, email),
           blood_type = COALESCE(?, blood_type)
       WHERE id = ?`,
      [reqRow.full_name, reqRow.address, reqRow.phone, reqRow.email, reqRow.blood_type, reqRow.user_id]
    );
    await db.run(`UPDATE profile_update_requests SET status = 'APPROVED' WHERE id = ?`, [id]);
  } else {
    await db.run(`UPDATE profile_update_requests SET status = 'REJECTED' WHERE id = ?`, [id]);
  }

  notifyAll();
  res.json({ success: true, message: isApprove ? 'Đã duyệt và cập nhật SĐT / Email' : 'Đã từ chối yêu cầu' });
}
router.post('/profile-requests/:id/review', handleReviewProfileRequest);
router.post('/coordinator/profile-requests/:id/review', handleReviewProfileRequest);

router.post('/profile-requests/:id/approve', async (req, res) => {
  const db = await getDb();
  const reqRow = await db.get('SELECT * FROM profile_update_requests WHERE id = ?', [req.params.id]);
  if (!reqRow) return res.json({ success: false, message: 'Không tìm thấy yêu cầu' });

  await db.run(
    `UPDATE users
     SET full_name = COALESCE(?, full_name),
         address = COALESCE(?, address),
         phone = COALESCE(?, phone),
         email = COALESCE(?, email),
         blood_type = COALESCE(?, blood_type)
     WHERE id = ?`,
    [reqRow.full_name, reqRow.address, reqRow.phone, reqRow.email, reqRow.blood_type, reqRow.user_id]
  );
  await db.run(`UPDATE profile_update_requests SET status = 'APPROVED' WHERE id = ?`, [req.params.id]);
  notifyAll();
  res.json({ success: true, message: 'Đã duyệt yêu cầu' });
});

router.post('/profile-requests/:id/reject', async (req, res) => {
  const db = await getDb();
  await db.run(`UPDATE profile_update_requests SET status = 'REJECTED' WHERE id = ?`, [req.params.id]);
  notifyAll();
  res.json({ success: true, message: 'Đã từ chối yêu cầu' });
});

// Notifications (Hàng đợi thông báo Email + Gửi email thật bằng Nodemailer)
router.get('/notifications', async (req, res) => {
  const db = await getDb();
  res.json(await db.all(`
    SELECT n.*, u.full_name, u.email, u.blood_type
    FROM notifications n
    JOIN users u ON n.user_id = u.id
    ORDER BY n.id DESC
    LIMIT 50
  `));
});

async function handleBroadcast(req, res) {
  const db = await getDb();
  const bloodType = (req.body.bloodType ?? req.body.blood_type ?? 'O').trim();
  const message = req.body.message ?? req.body.content;
  const content = message || `Vận động khẩn cấp hiến máu nhóm máu ${bloodType}`;

  let users;
  if (['A', 'B', 'O', 'AB'].includes(bloodType)) {
    users = await db.all(
      `SELECT id, full_name, email FROM users WHERE role = 'STUDENT' AND (blood_type = ? OR blood_type = ? OR blood_type = ?)`,
      [bloodType, `${bloodType}+`, `${bloodType}-`]
    );
  } else {
    users = await db.all(
      `SELECT id, full_name, email FROM users WHERE role = 'STUDENT' AND blood_type = ?`,
      [bloodType]
    );
  }

  let sentCount = 0;
  let failedCount = 0;

  for (const u of users) {
    let status = 'FAILED';

    if (u.email && u.email.includes('@')) {
      const htmlContent = `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #222;">
          <h2 style="color: #d32f2f;">🩸 Vận động khẩn cấp hiến máu nhóm ${bloodType}</h2>
          <p>Chào <strong>${u.full_name || 'bạn'}</strong>,</p>
          <p>${content}</p>
          <p>Nếu bạn đủ điều kiện sức khỏe, hãy đăng nhập hệ thống để đăng ký khung giờ tham gia gần nhất.</p>
          <hr style="border:none;border-top:1px solid #eee;margin:20px 0;" />
          <small style="color:#666;">Email tự động từ Hệ thống Quản lý Hiến máu Tình nguyện.</small>
        </div>
      `;

      const mailRes = await sendEmail(
        u.email,
        `[Khẩn cấp] Vận động hiến máu nhóm ${bloodType}`,
        `Chào ${u.full_name || 'bạn'},\n\n${content}`,
        htmlContent
      );

      if (mailRes.ok) {
        status = 'SENT';
        sentCount++;
      } else {
        failedCount++;
      }
    } else {
      failedCount++;
    }

    await db.run(
      `INSERT INTO notifications (user_id, content, status, sent_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
      [u.id, content, status]
    );
  }

  notifyAll();
  res.json({
    success: true,
    message: `Đã xử lý ${users.length} sinh viên nhóm ${bloodType}: gửi thành công ${sentCount} email, thất bại/thiếu email ${failedCount}.`
  });
}
router.post('/notifications/broadcast', handleBroadcast);
router.post('/coordinator/call-blood', handleBroadcast);

// Health Results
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

// Statistics (Hỗ trợ cả /statistics/:campaignId và /stats?campaignId=...)
router.get('/statistics/:campaignId', async (req, res) => {
  res.json(await donationService.getStatistics(req.params.campaignId));
});
router.get('/stats', async (req, res) => {
  res.json(await donationService.getStatistics(req.query.campaignId));
});

module.exports = router;