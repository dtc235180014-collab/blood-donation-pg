async function sendEmail(to, subject, text, html) {
  const apiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.EMAIL_FROM || 'Hệ thống Hiến máu TNUT <onboarding@resend.dev>';

  if (!apiKey) {
    console.error('[EmailService] Chưa cấu hình RESEND_API_KEY trong Environment');
    return { ok: false, error: 'Chưa cấu hình RESEND_API_KEY' };
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [to],
        subject: subject,
        text: text,
        html: html || text
      })
    });

    const data = await response.json();

    if (!response.ok) {
      console.error(`[EmailService] Lỗi gửi tới ${to}:`, data.message || data);
      return { ok: false, error: data.message || 'Gửi thất bại' };
    }

    console.log(`[EmailService] Đã gửi thành công tới ${to} (ID: ${data.id})`);
    return { ok: true, id: data.id };
  } catch (err) {
    console.error(`[EmailService] Lỗi kết nối tới ${to}:`, err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = { sendEmail };