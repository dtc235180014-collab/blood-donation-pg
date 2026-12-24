const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

/**
 * Gửi email thật qua Gmail SMTP (Nodemailer)
 * @param {string} to - Địa chỉ email người nhận
 * @param {string} subject - Tiêu đề email
 * @param {string} text - Nội dung dạng văn bản
 * @param {string} [html] - Nội dung dạng HTML (tùy chọn)
 */
async function sendEmail(to, subject, text, html) {
  if (!to || !to.includes('@')) {
    return { ok: false, reason: 'Email người nhận không hợp lệ' };
  }
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    console.warn('[EmailService] Chưa cấu hình EMAIL_USER hoặc EMAIL_PASS trong Environment');
    return { ok: false, reason: 'Thiếu cấu hình EMAIL_USER / EMAIL_PASS' };
  }

  try {
    const info = await transporter.sendMail({
      from: `"Hệ thống Hiến máu Tình nguyện" <${process.env.EMAIL_USER}>`,
      to,
      subject,
      text,
      html: html || undefined
    });
    console.log(`[EmailService] Đã gửi thành công tới ${to}: ${info.messageId}`);
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[EmailService] Lỗi gửi tới ${to}:`, err.message);
    return { ok: false, reason: err.message };
  }
}

module.exports = { sendEmail };