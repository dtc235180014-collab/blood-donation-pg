const { Pool } = require('pg');

let dbInstance = null;

// Tự động chuyển tham số ? (của SQLite) sang $1, $2, ... (của PostgreSQL)
function convertPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

async function getDb() {
  if (dbInstance) return dbInstance;

  if (!process.env.DATABASE_URL) {
    throw new Error('Thiếu biến môi trường DATABASE_URL cho PostgreSQL!');
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes('localhost') || process.env.DATABASE_URL.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false }
  });

  dbInstance = {
    pool,
    exec: async (sql) => {
      await pool.query(sql);
    },
    get: async (sql, params = []) => {
      const arr = Array.isArray(params) ? params : [params];
      const pgSql = convertPlaceholders(sql);
      const res = await pool.query(pgSql, arr);
      return res.rows[0] || undefined;
    },
    all: async (sql, params = []) => {
      const arr = Array.isArray(params) ? params : [params];
      const pgSql = convertPlaceholders(sql);
      const res = await pool.query(pgSql, arr);
      return res.rows;
    },
    run: async (sql, params = []) => {
      const arr = Array.isArray(params) ? params : [params];
      let pgSql = convertPlaceholders(sql).trim();

      // Tự động thêm RETURNING id cho câu lệnh INSERT để trả về lastID giống SQLite
      const isInsert = /^INSERT\s+INTO/i.test(pgSql);
      if (isInsert && !/RETURNING\s+/i.test(pgSql)) {
        pgSql = pgSql.replace(/;?\s*$/, '') + ' RETURNING id';
      }

      const res = await pool.query(pgSql, arr);
      return {
        lastID: res.rows && res.rows[0] ? res.rows[0].id : null,
        changes: res.rowCount || 0
      };
    }
  };

  // Khởi tạo bảng chuẩn PostgreSQL (dùng SERIAL thay cho AUTOINCREMENT, TIMESTAMP thay cho DATETIME)
  await dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'STUDENT',
      student_code TEXT,
      full_name TEXT NOT NULL,
      address TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      blood_type TEXT DEFAULT 'O',
      last_donation_date TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS profile_update_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      address TEXT,
      phone TEXT,
      email TEXT,
      blood_type TEXT NOT NULL,
      status TEXT DEFAULT 'PENDING',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      description TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS time_slots (
      id SERIAL PRIMARY KEY,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      max_capacity INTEGER NOT NULL,
      registered_count INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      slot_id INTEGER NOT NULL REFERENCES time_slots(id) ON DELETE CASCADE,
      status TEXT DEFAULT 'REGISTERED',
      attendance_status TEXT DEFAULT 'PENDING'
    );

    CREATE TABLE IF NOT EXISTS donation_results (
      id SERIAL PRIMARY KEY,
      registration_id INTEGER UNIQUE NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
      volume_ml INTEGER DEFAULT 350,
      health_note TEXT DEFAULT '',
      recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'PENDING',
      retry_count INTEGER DEFAULT 0,
      sent_at TIMESTAMP DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Dữ liệu mẫu khởi tạo ban đầu
  const userCount = await dbInstance.get('SELECT COUNT(*)::int AS cnt FROM users');
  if (userCount && userCount.cnt === 0) {
    await dbInstance.run(
      `INSERT INTO users (username, password, role, student_code, full_name, address, phone, email, blood_type, last_donation_date)
       VALUES ('admin', '123456', 'COORDINATOR', 'CB001', 'Cán bộ Điều phối TNUT', 'TP. Thái Nguyên', '0988000111', 'admin@tnut.edu.vn', 'O', NULL)`
    );
    await dbInstance.run(
      `INSERT INTO users (username, password, role, student_code, full_name, address, phone, email, blood_type, last_donation_date)
       VALUES ('sv1', '123456', 'STUDENT', 'DTC235001', 'Nguyễn Văn An', 'KTX Khu B - TNUT', '0912345678', 'an.dtc235001@tnut.edu.vn', 'O', NULL)`
    );
    await dbInstance.run(
      `INSERT INTO users (username, password, role, student_code, full_name, address, phone, email, blood_type, last_donation_date)
       VALUES ('sv2', '123456', 'STUDENT', 'DTC235002', 'Trần Thị Bình', 'Tích Lương - Thái Nguyên', '0987654321', 'binh.dtc235002@tnut.edu.vn', 'AB', '2026-11-15')`
    );

    const camp = await dbInstance.run(
      `INSERT INTO campaigns (name, start_date, end_date, description)
       VALUES ('Chủ Nhật Đỏ TNUT Đợt 1 - 2026', '2026-12-20', '2026-12-21', 'Ngày hội hiến máu tình nguyện tại Hội trường lớn ĐH Công nghiệp Thái Nguyên')`
    );
    const campId = camp.lastID;

    await dbInstance.run(
      `INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, '07:30', '09:30', 5, 0)`,
      [campId]
    );
    await dbInstance.run(
      `INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, '09:30', '11:30', 3, 0)`,
      [campId]
    );
    await dbInstance.run(
      `INSERT INTO time_slots (campaign_id, start_time, end_time, max_capacity, registered_count) VALUES (?, '13:30', '15:30', 4, 0)`,
      [campId]
    );
  }

  return dbInstance;
}

module.exports = getDb;