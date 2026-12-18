const getDb = require('../dataAccess/db');

// Hàng đợi xử lý tuần tự để chống tranh chấp chỗ (Concurrency Control)
let txQueue = Promise.resolve();
function runSerialized(fn) {
  const next = txQueue.then(fn, fn);
  txQueue = next.catch(() => {});
  return next;
}

function formatDateVN(isoDate) {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

class DonationService {
  // 1. ĐĂNG KÝ & ĐĂNG NHẬP (Chỉ cần username, password, role)
  async registerAccount(username, password, role, fullName = '') {
    const db = await getDb();
    if (!username || !password) {
      return { success: false, message: 'Vui lòng nhập đầy đủ Tên đăng nhập và Mật khẩu!' };
    }
    const cleanRole = role === 'COORDINATOR' ? 'COORDINATOR' : 'STUDENT';
    const existing = await db.get('SELECT id FROM users WHERE username = ?', [username.trim()]);
    if (existing) {
      return { success: false, message: 'Tên đăng nhập đã tồn tại, vui lòng chọn tên khác!' };
    }

    const displayName = fullName.trim() || (cleanRole === 'COORDINATOR' ? `Điều phối viên (${username})` : `Sinh viên (${username})`);
    const defaultCode = cleanRole === 'STUDENT' ? `SV_${username.toUpperCase()}` : `CB_${username.toUpperCase()}`;

    const result = await db.run(
      `INSERT INTO users (username, password, role, student_code, full_name) VALUES (?, ?, ?, ?, ?)`,
      [username.trim(), password, cleanRole, defaultCode, displayName]
    );
    const user = await db.get('SELECT id, username, role, student_code, full_name, address, phone, email, blood_type, last_donation_date FROM users WHERE id = ?', [result.lastID]);
    return { success: true, message: 'Đăng ký tài khoản thành công!', user };
  }

  async loginAccount(username, password, role) {
    const db = await getDb();
    const user = await db.get(
      'SELECT id, username, role, student_code, full_name, address, phone, email, blood_type, last_donation_date FROM users WHERE username = ? AND password = ?',
      [username.trim(), password]
    );
    if (!user) {
      return { success: false, message: 'Sai tên đăng nhập hoặc mật khẩu!' };
    }
    if (role && user.role !== role) {
      return { success: false, message: `Tài khoản này thuộc vai trò ${user.role === 'COORDINATOR' ? 'Điều phối viên' : 'Sinh viên'}, vui lòng chọn đúng vai trò!` };
    }
    return { success: true, message: 'Đăng nhập thành công!', user };
  }

  async getUserById(id) {
    const db = await getDb();
    return await db.get('SELECT id, username, role, student_code, full_name, address, phone, email, blood_type, last_donation_date FROM users WHERE id = ?', [id]);
  }

  // 2. QUẢN LÝ CHIẾN DỊCH HIẾN MÁU
  async getCampaigns() {
    const db = await getDb();
    return await db.all('SELECT * FROM campaigns ORDER BY id DESC');
  }

  async createCampaign(name, startDate, endDate, description) {
    const db = await getDb();
    if (!name || !startDate || !endDate) {
      return { success: false, message: 'Vui lòng nhập Tên chiến dịch, Ngày bắt đầu và Ngày kết thúc!' };
    }
    const res = await db.run(
      'INSERT INTO campaigns (name, start_date, end_date, description) VALUES (?, ?, ?, ?)',
      [name.trim(), startDate, endDate, description || '']
    );
    // Tạo sẵn 2 khung giờ mặc định cho chiến dịch mới để tiện sử dụng
    await db.run('INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, ?, ?, ?, 0)', [res.lastID, '07:30', '09:30', 10]);
    await db.run('INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, ?, ?, ?, 0)', [res.lastID, '13:30', '15:30', 10]);
    return { success: true, message: 'Đã tạo mới chiến dịch hiến máu thành công!', id: res.lastID };
  }

  // 3. QUẢN LÝ KHUNG GIỜ & SỨC CHỨA
  async createSlot(campaignId, startTime, endTime, maxCapacity) {
    const db = await getDb();
    await db.run(
      'INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, ?, ?, ?, 0)',
      [campaignId, startTime, endTime, maxCapacity]
    );
    return { success: true, message: 'Đã thêm khung giờ mới!' };
  }

  async updateSlot(slotId, startTime, endTime, maxCapacity) {
    const db = await getDb();
    const slot = await db.get('SELECT * FROM time_slots WHERE id = ?', [slotId]);
    if (!slot) return { success: false, message: 'Không tìm thấy khung giờ!' };
    if (maxCapacity < slot.registered_count) {
      return { success: false, message: `Sức chứa mới (${maxCapacity}) không được nhỏ hơn số người đã đăng ký (${slot.registered_count})!` };
    }
    await db.run('UPDATE time_slots SET start_time = ?, end_time = ?, max_capacity = ? WHERE id = ?', [startTime, endTime, maxCapacity, slotId]);
    return { success: true, message: 'Cập nhật khung giờ thành công!' };
  }

  async deleteSlot(slotId) {
    const db = await getDb();
    const slot = await db.get('SELECT * FROM time_slots WHERE id = ?', [slotId]);
    if (!slot) return { success: false, message: 'Không tìm thấy khung giờ!' };
    if (slot.registered_count > 0) {
      return { success: false, message: 'Không thể xóa khung giờ đã có sinh viên đăng ký!' };
    }
    await db.run('DELETE FROM time_slots WHERE id = ?', [slotId]);
    return { success: true, message: 'Đã xóa khung giờ!' };
  }

  // 4. ĐĂNG KÝ HIẾN MÁU (KIỂM TRA GIÃN CÁCH 12 TUẦN = 84 NGÀY)
  async registerDonation(userId, campaignId, slotId) {
    return runSerialized(async () => {
      const db = await getDb();
      await db.exec('BEGIN');
      try {
        const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
        const campaign = await db.get('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
        if (!user || !campaign) throw new Error('Không tìm thấy thông tin sinh viên hoặc chiến dịch!');

        // Kiểm tra quy tắc giãn cách tối thiểu 12 tuần (84 ngày)
        if (user.last_donation_date) {
          const lastDate = new Date(user.last_donation_date);
          const campDate = new Date(campaign.start_date);
          const diffDays = Math.floor((campDate - lastDate) / (1000 * 60 * 60 * 24));
          if (diffDays < 84) {
            throw new Error(`Bạn chưa đủ thời gian giãn cách tối thiểu 12 tuần kể từ lần hiến máu gần nhất (ngày ${formatDateVN(user.last_donation_date)})`);
          }
        }

        const existing = await db.get(
          `SELECT id FROM registrations WHERE user_id = ? AND campaign_id = ? AND status = 'REGISTERED'`,
          [userId, campaignId]
        );
        if (existing) throw new Error('Bạn đã đăng ký một khung giờ trong chiến dịch này rồi! Hãy dùng nút Đổi lịch nếu muốn đổi ca.');

        const slot = await db.get('SELECT * FROM time_slots WHERE id = ?', [slotId]);
        if (!slot) throw new Error('Khung giờ không tồn tại!');
        if (slot.registered_count >= slot.max_capacity) {
          throw new Error('Khung giờ này đã hết ghế trống!');
        }

        await db.run('UPDATE time_slots SET registered_count = registered_count + 1 WHERE id = ?', [slotId]);
        await db.run(
          `INSERT INTO registrations (user_id, campaign_id, slot_id, status, attendance_status) VALUES (?, ?, ?, 'REGISTERED', 'PENDING')`,
          [userId, campaignId, slotId]
        );
        await db.run(
          `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
          [userId, `[${campaign.name}] Đăng ký thành công ca ${slot.start_time}-${slot.end_time} cho ${user.full_name}`]
        );

        await db.exec('COMMIT');
        return { success: true, message: 'Đăng ký tham gia hiến máu thành công!' };
      } catch (err) {
        await db.exec('ROLLBACK');
        return { success: false, message: err.message };
      }
    });
  }

  // 5. ĐỔI LỊCH & HỦY LỊCH (Giải phóng +1 slot)
  async rescheduleDonation(userId, campaignId, newSlotId) {
    return runSerialized(async () => {
      const db = await getDb();
      await db.exec('BEGIN');
      try {
        const reg = await db.get(
          `SELECT * FROM registrations WHERE user_id = ? AND campaign_id = ? AND status = 'REGISTERED'`,
          [userId, campaignId]
        );
        if (!reg) throw new Error('Bạn chưa có lịch đăng ký nào trong chiến dịch này để đổi!');
        if (reg.slot_id === Number(newSlotId)) throw new Error('Bạn đang ở chính khung giờ này rồi!');

        const newSlot = await db.get('SELECT * FROM time_slots WHERE id = ?', [newSlotId]);
        if (!newSlot || newSlot.registered_count >= newSlot.max_capacity) {
          throw new Error('Khung giờ mới đã hết ghế trống!');
        }

        await db.run('UPDATE time_slots SET registered_count = registered_count - 1 WHERE id = ?', [reg.slot_id]);
        await db.run('UPDATE time_slots SET registered_count = registered_count + 1 WHERE id = ?', [newSlotId]);
        await db.run('UPDATE registrations SET slot_id = ? WHERE id = ?', [newSlotId, reg.id]);

        await db.run(
          `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
          [userId, `Đã đổi lịch hiến máu sang ca ${newSlot.start_time}-${newSlot.end_time}`]
        );

        await db.exec('COMMIT');
        return { success: true, message: 'Đổi khung giờ thành công!' };
      } catch (err) {
        await db.exec('ROLLBACK');
        return { success: false, message: err.message };
      }
    });
  }

  async cancelDonation(userId, campaignId) {
    return runSerialized(async () => {
      const db = await getDb();
      await db.exec('BEGIN');
      try {
        const reg = await db.get(
          `SELECT * FROM registrations WHERE user_id = ? AND campaign_id = ? AND status = 'REGISTERED'`,
          [userId, campaignId]
        );
        if (!reg) throw new Error('Không tìm thấy lịch đăng ký hiện tại để hủy!');

        await db.run('UPDATE time_slots SET registered_count = registered_count - 1 WHERE id = ?', [reg.slot_id]);
        await db.run(`UPDATE registrations SET status = 'CANCELLED' WHERE id = ?`, [reg.id]);
        await db.run(
          `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
          [userId, `Đã hủy lịch đăng ký hiến máu (giải phóng +1 ghế trống).`]
        );

        await db.exec('COMMIT');
        return { success: true, message: 'Đã hủy lịch đăng ký và giải phóng +1 ghế trống!' };
      } catch (err) {
        await db.exec('ROLLBACK');
        return { success: false, message: err.message };
      }
    });
  }

  // 6. CẬP NHẬT THÔNG TIN SINH VIÊN (CẦN ĐIỀU PHỐI VIÊN XÁC NHẬN)
  async requestProfileUpdate(userId, fullName, address, phone, email, bloodType) {
    const db = await getDb();
    if (!fullName) return { success: false, message: 'Họ tên không được để trống!' };

    await db.run(`DELETE FROM profile_update_requests WHERE user_id = ? AND status = 'PENDING'`, [userId]);
    await db.run(
      `INSERT INTO profile_update_requests (user_id, full_name, address, phone, email, blood_type, status)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`,
      [userId, fullName.trim(), address || '', phone || '', email || '', bloodType || 'O']
    );
    return { success: true, message: 'Đã gửi yêu cầu cập nhật thông tin! Vui lòng chờ Điều phối viên xác nhận.' };
  }

  async getPendingProfileRequests() {
    const db = await getDb();
    return await db.all(`
      SELECT r.*, u.username, u.student_code
      FROM profile_update_requests r
      JOIN users u ON r.user_id = u.id
      WHERE r.status = 'PENDING'
      ORDER BY r.id DESC
    `);
  }

  async reviewProfileRequest(requestId, approve) {
    const db = await getDb();
    const reqItem = await db.get('SELECT * FROM profile_update_requests WHERE id = ?', [requestId]);
    if (!reqItem) return { success: false, message: 'Không tìm thấy yêu cầu!' };

    if (approve) {
      await db.run(
        `UPDATE users SET full_name = ?, address = ?, phone = ?, email = ?, blood_type = ? WHERE id = ?`,
        [reqItem.full_name, reqItem.address, reqItem.phone, reqItem.email, reqItem.blood_type, reqItem.user_id]
      );
      await db.run(`UPDATE profile_update_requests SET status = 'APPROVED' WHERE id = ?`, [requestId]);
      await db.run(
        `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
        [reqItem.user_id, `Điều phối viên đã XÁC NHẬN cập nhật thông tin hồ sơ của bạn.`]
      );
      return { success: true, message: 'Đã phê duyệt và cập nhật thông tin sinh viên!' };
    } else {
      await db.run(`UPDATE profile_update_requests SET status = 'REJECTED' WHERE id = ?`, [requestId]);
      await db.run(
        `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
        [reqItem.user_id, `Yêu cầu cập nhật thông tin hồ sơ của bạn đã bị từ chối.`]
      );
      return { success: true, message: 'Đã từ chối yêu cầu cập nhật!' };
    }
  }

  // 7. ĐIỂM DANH & CẬP NHẬT KẾT QUẢ SAU HIẾN MÁU
  async getCampaignRegistrations(campaignId) {
    const db = await getDb();
    return await db.all(`
      SELECT r.id as reg_id, r.status as reg_status, r.attendance_status,
             u.id as user_id, u.username, u.student_code, u.full_name, u.blood_type, u.phone,
             t.start_time, t.end_time,
             dr.volume_ml, dr.health_note
      FROM registrations r
      JOIN users u ON r.user_id = u.id
      JOIN time_slots t ON r.slot_id = t.id
      LEFT JOIN donation_results dr ON dr.registration_id = r.id
      WHERE r.campaign_id = ? AND r.status = 'REGISTERED'
      ORDER BY r.id DESC
    `, [campaignId]);
  }

  async updateAttendanceAndResult(regId, attendanceStatus, volumeMl, healthNote) {
    const db = await getDb();
    const reg = await db.get(`
      SELECT r.*, c.start_date
      FROM registrations r
      JOIN campaigns c ON r.campaign_id = c.id
      WHERE r.id = ?
    `, [regId]);
    if (!reg) return { success: false, message: 'Không tìm thấy lượt đăng ký!' };

    await db.run('UPDATE registrations SET attendance_status = ? WHERE id = ?', [attendanceStatus, regId]);

    if (attendanceStatus === 'ATTENDED') {
      await db.run('UPDATE users SET last_donation_date = ? WHERE id = ?', [reg.start_date, reg.user_id]);

      const existingRes = await db.get('SELECT id FROM donation_results WHERE registration_id = ?', [regId]);
      if (existingRes) {
        await db.run(
          'UPDATE donation_results SET volume_ml = ?, health_note = ? WHERE registration_id = ?',
          [volumeMl || 350, healthNote || 'Hiến máu thành công, sức khỏe ổn định', regId]
        );
      } else {
        await db.run(
          'INSERT INTO donation_results (registration_id, volume_ml, health_note) VALUES (?, ?, ?)',
          [regId, volumeMl || 350, healthNote || 'Hiến máu thành công, sức khỏe ổn định']
        );
      }
      await db.run(
        `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
        [reg.user_id, `Cảm ơn bạn đã tham gia hiến máu (${volumeMl || 350}ml). Kết quả đã được cập nhật vào hồ sơ!`]
      );
    } else {
      await db.run(
        `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
        [reg.user_id, `Trạng thái tham gia hiến máu được cập nhật: Vắng mặt / Không đủ điều kiện sức khỏe.`]
      );
    }

    return { success: true, message: 'Đã cập nhật điểm danh và kết quả hiến máu!' };
  }

  // 8. VẬN ĐỘNG NHÓM MÁU & QUẢN LÝ SINH VIÊN & THỐNG KÊ
  async callForBloodType(campaignId, bloodType) {
    const db = await getDb();
    const campaign = await db.get('SELECT name FROM campaigns WHERE id = ?', [campaignId]);
    const users = await db.all(`SELECT id, full_name, email FROM users WHERE role = 'STUDENT' AND blood_type = ?`, [bloodType]);
    for (const u of users) {
      await db.run(
        `INSERT INTO notifications (user_id, content, status) VALUES (?, ?, 'PENDING')`,
        [u.id, `[KHẨN CẤP - ${campaign ? campaign.name : 'TNUT'}] Kêu gọi SV ${u.full_name} (${u.email || 'chưa có email'}) hiến nhóm máu ${bloodType}`]
      );
    }
    return { success: true, queuedCount: users.length };
  }

  async getUsers(search = '', bloodType = '') {
    const db = await getDb();
    let sql = `SELECT id, username, role, student_code, full_name, address, phone, email, blood_type, last_donation_date FROM users WHERE role = 'STUDENT'`;
    const params = [];
    if (search) {
      sql += ` AND (full_name ILIKE ? OR student_code ILIKE ? OR username ILIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (bloodType) {
      sql += ` AND blood_type = ?`;
      params.push(bloodType);
    }
    sql += ` ORDER BY id DESC`;
    return await db.all(sql, params);
  }

  async deleteUser(userId) {
    const db = await getDb();
    const activeReg = await db.get(`SELECT id FROM registrations WHERE user_id = ? AND status = 'REGISTERED'`, [userId]);
    if (activeReg) {
      return { success: false, message: 'Sinh viên đang có lịch đăng ký, hãy hủy lịch trước khi xóa!' };
    }
    await db.run('DELETE FROM users WHERE id = ?', [userId]);
    return { success: true, message: 'Đã xóa sinh viên khỏi hệ thống!' };
  }

  async getStatistics(campaignId = 1) {
    const db = await getDb();
    const totalStudents = await db.get(`SELECT COUNT(*)::int AS count FROM users WHERE role = 'STUDENT'`);
    const slotStats = await db.get('SELECT COALESCE(SUM(max_capacity), 0)::int AS "totalCap", COALESCE(SUM(registered_count), 0)::int AS "totalReg" FROM time_slots WHERE campaign_id = ?', [campaignId]);
    const attendedStats = await db.get(`SELECT COUNT(*)::int AS count FROM registrations WHERE campaign_id = ? AND status = 'REGISTERED' AND attendance_status = 'ATTENDED'`, [campaignId]);
    const bloodStats = await db.all(`SELECT blood_type, COUNT(*)::int AS count FROM users WHERE role = 'STUDENT' GROUP BY blood_type`);

    return {
      totalStudents: totalStudents ? totalStudents.count : 0,
      totalCapacity: slotStats ? slotStats.totalCap : 0,
      totalRegistered: slotStats ? slotStats.totalReg : 0,
      totalAttended: attendedStats ? attendedStats.count : 0,
      byBloodType: bloodStats
    };
  }
}

module.exports = new DonationService();