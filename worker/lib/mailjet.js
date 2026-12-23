/**
 * Mailjet Send API v3.1 client for Medicsys Pharmacy OTP & Payment Invoice emails.
 * Responsive table-based HTML emails themed in Medicsys Pharmacy Green, Crisp White,
 * and Tomato Red accents with inline CID PNG QR images.
 */

import { buildPaymentInvoicePdfBytes, uint8ArrayToBase64 } from './invoicePdf.js';
import { generateQrPngBase64 } from './qr.js';

const MAILJET_SEND_URL = 'https://api.mailjet.com/v3.1/send';
const DEFAULT_FROM_EMAIL = 'no-reply@medicsyspharmacy.in';
const DEFAULT_ACCOUNTS_EMAIL = 'account@medicsyspharmacy.in';
const CONTACT_RECIPIENT_EMAIL = 'raju@medicsyspharmacy.in';
const CONTACT_RECIPIENT_NAME = 'Raju Kumar — Medicsys Pharmacy';
const QR_CID = 'medicsys-qr-pass';

function resolveMailjetSendUrl(request, env) {
  const devProxyUrl = String(env?.DEV_MAILJET_SEND_URL || '').trim();
  if (!devProxyUrl || !request) {
    return MAILJET_SEND_URL;
  }

  try {
    const reqHost = new URL(request.url).hostname;
    const proxyUrl = new URL(devProxyUrl);
    if (
      (reqHost === 'localhost' || reqHost === '127.0.0.1') &&
      proxyUrl.protocol === 'http:' &&
      proxyUrl.hostname === '127.0.0.1'
    ) {
      return devProxyUrl;
    }
  } catch {
    // Fall back to direct Mailjet endpoint if URL parsing fails
  }

  return MAILJET_SEND_URL;
}

/**
 * UTF-8 safe Base64 encoder compatible with Cloudflare Workers.
 */
function encodeBasicAuth(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapResponsiveEmailDocument({ title, bodyHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${escapeHtml(title)}</title>
  <style>
    body, table, td, p, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    img { border: 0; outline: none; text-decoration: none; -ms-interpolation-mode: bicubic; }
    @media only screen and (max-width: 600px) {
      .email-outer-pad { padding: 12px 8px !important; }
      .email-card { border-radius: 16px !important; }
      .email-pad { padding: 18px 14px !important; }
      .email-header-pad { padding: 20px 16px !important; }
      .email-title { font-size: 20px !important; line-height: 1.25 !important; }
      .email-otp-digits { font-size: 26px !important; letter-spacing: 0.14em !important; }
      .email-stack-cell {
        display: block !important;
        width: 100% !important;
        box-sizing: border-box !important;
        border-left: none !important;
        border-top: 1px solid #DCECE0 !important;
      }
      .email-stack-cell--first {
        border-top: none !important;
      }
      .email-items-cell { padding: 8px 6px !important; font-size: 12px !important; }
    }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#F8FCF8; font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; color:#064B32;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; background-color:#F8FCF8;">
    <tr>
      <td align="center" class="email-outer-pad" style="padding:24px 12px;">
        ${bodyHtml}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function getOtpCopy(purpose) {
  if (purpose === 'signup') {
    return {
      badge: 'Account Verification',
      subject: 'Verify your Medicsys Pharmacy account — OTP Code',
      heading: 'Verify your email address',
      intro:
        'Thank you for registering with Medicsys Pharmacy. Enter the verification code below to activate your account:',
    };
  }
  if (purpose === 'reset_password') {
    return {
      badge: 'Password Reset',
      subject: 'Reset your Medicsys Pharmacy password — OTP Code',
      heading: 'Password reset verification',
      intro:
        'We received a request to reset your Medicsys Pharmacy account password. Use the verification code below to proceed:',
    };
  }
  return {
    badge: 'Secure Sign-In',
    subject: 'Your Medicsys Pharmacy sign-in OTP code',
    heading: 'Sign in with one-time verification code',
    intro:
      'Use the one-time verification code below to sign in to your Medicsys Pharmacy account:',
  };
}

/**
 * Send a responsive Green/White/Tomato-Red 6-digit OTP email through Mailjet v3.1.
 */
export async function sendOtpEmail({
  toEmail,
  toName,
  otpCode,
  purpose,
  expiresMinutes = 10,
  request = null,
  env,
}) {
  const apiKey = String(env?.MAILJET_API_KEY || '').trim();
  const secretKey = String(env?.MAILJET_SECRET_KEY || '').trim();
  const fromEmail = String(env?.MAILJET_FROM_EMAIL || '').trim();
  const fromName = String(env?.MAILJET_FROM_NAME || 'Medicsys Pharmacy').trim();

  if (!apiKey || !secretKey) {
    return {
      ok: false,
      status: 503,
      error:
        'Mailjet credentials (MAILJET_API_KEY / MAILJET_SECRET_KEY) are not configured on the server.',
    };
  }

  if (!fromEmail) {
    return {
      ok: false,
      status: 503,
      error:
        'Mailjet sender address (MAILJET_FROM_EMAIL) is not configured on the server.',
    };
  }

  const copy = getOtpCopy(purpose);
  const safeName = escapeHtml(toName || 'Medicsys Customer');
  const safeOtp = escapeHtml(otpCode);

  const textPart = [
    `Hello ${toName || 'Medicsys Customer'},`,
    '',
    copy.intro,
    '',
    `Your verification code: ${otpCode}`,
    `This code expires in ${expiresMinutes} minutes.`,
    '',
    'If you did not request this code, you can safely ignore this email. Never share your OTP with anyone.',
    '',
    '— Medicsys Pharmacy (medicsyspharmacy.in)',
    'Support: support@medicsyspharmacy.in',
  ].join('\n');

  const bodyHtml = `
    <table role="presentation" class="email-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px; width:100%; background-color:#FFFFFF; border:1px solid #DCECE0; border-radius:20px; overflow:hidden;">
      <tr>
        <td class="email-header-pad" style="background:linear-gradient(135deg,#064B32 0%,#078A3D 100%); padding:22px 26px; border-bottom:4px solid #F3272F;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <div style="font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#B8F0B7; margin-bottom:6px;">
                  Medicsys Pharmacy &bull; Satanpur
                </div>
                <div class="email-title" style="font-size:21px; font-weight:800; line-height:1.25; color:#FFFFFF;">
                  ${escapeHtml(copy.heading)}
                </div>
              </td>
              <td align="right" style="vertical-align:top;">
                <span style="display:inline-block; background-color:#F3272F; color:#FFFFFF; font-size:11px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase; padding:5px 11px; border-radius:999px; white-space:nowrap;">
                  ${escapeHtml(copy.badge)}
                </span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td class="email-pad" style="padding:26px;">
          <p style="margin:0 0 18px; font-size:15px; line-height:1.6; color:#53665B;">
            Hello <strong style="color:#064B32;">${safeName}</strong>,<br />
            ${escapeHtml(copy.intro)}
          </p>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EFF9F0; border:1.5px solid #078A3D; border-radius:16px; margin-bottom:18px;">
            <tr>
              <td align="center" style="padding:20px 14px;">
                <div style="font-size:11px; font-weight:700; color:#078A3D; margin-bottom:8px; text-transform:uppercase; letter-spacing:0.1em;">
                  One-Time Verification Code
                </div>
                <div class="email-otp-digits" style="font-size:34px; font-weight:800; letter-spacing:0.22em; color:#075C35; line-height:1.15;">
                  ${safeOtp}
                </div>
                <div style="margin-top:10px; font-size:12px; font-weight:700; color:#DE2028;">
                  Valid for ${expiresMinutes} minutes only
                </div>
              </td>
            </tr>
          </table>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FFF5F5; border-left:4px solid #F3272F; border-radius:0 12px 12px 0; margin-bottom:18px;">
            <tr>
              <td style="padding:12px 14px; font-size:13px; line-height:1.55; color:#53665B;">
                <strong style="color:#DE2028;">Security Notice:</strong> Never share this OTP with anyone. Medicsys Pharmacy staff will never call or message asking for your code.
              </td>
            </tr>
          </table>

          <hr style="border:none; border-top:1px solid #DCECE0; margin:18px 0;" />
          <p style="margin:0; font-size:12px; line-height:1.6; color:#53665B;">
            <strong style="color:#064B32;">Medicsys Pharmacy</strong> &bull; Healthy Life. Happier You.<br />
            Need help? Contact <a href="mailto:support@medicsyspharmacy.in" style="color:#078A3D; font-weight:600;">support@medicsyspharmacy.in</a>
          </p>
        </td>
      </tr>
    </table>
  `;

  const htmlPart = wrapResponsiveEmailDocument({
    title: copy.subject,
    bodyHtml,
  });

  let mjRes;
  try {
    const sendUrl = resolveMailjetSendUrl(request, env);
    mjRes = await fetch(sendUrl, {
      method: 'POST',
      headers: {
        Authorization: encodeBasicAuth(apiKey, secretKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        Messages: [
          {
            From: {
              Email: fromEmail,
              Name: fromName,
            },
            To: [
              {
                Email: toEmail,
                Name: toName || toEmail,
              },
            ],
            Subject: copy.subject,
            TextPart: textPart,
            HTMLPart: htmlPart,
          },
        ],
      }),
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'Unable to connect to Mailjet email service. Please try again shortly.',
    };
  }

  const data = await mjRes.json().catch(() => null);
  const msgResult = data?.Messages?.[0];
  if (!mjRes.ok || msgResult?.Status !== 'success') {
    const mailjetDetail =
      msgResult?.Errors?.[0]?.ErrorMessage ||
      data?.ErrorMessage ||
      `Mailjet request failed with status ${mjRes.status}.`;
    return {
      ok: false,
      status: 502,
      error: `Failed to deliver OTP email via Mailjet: ${mailjetDetail}`,
    };
  }

  return {
    ok: true,
    messageId: msgResult?.To?.[0]?.MessageID || null,
  };
}

/**
 * Send a responsive Green/White/Tomato-Red Payment Confirmation & PDF Invoice email
 * from `account@medicsyspharmacy.in` with an inline CID PNG QR code image when QR is included.
 */
export async function sendPaymentInvoiceEmail({
  toEmail,
  toName,
  customerPhone = '',
  invoiceType = 'Pharmacy Order',
  referenceNumber,
  razorpayPaymentId,
  razorpayOrderId = '',
  items = [],
  subtotalInr = 0,
  extraFeeLabel = 'Delivery Fee',
  extraFeeInr = 0,
  totalInr = 0,
  fulfillmentSummary = '',
  qrVerifyUrl = '',
  qrToken = '',
  createdAt = new Date().toISOString(),
  request = null,
  env,
}) {
  const apiKey = String(env?.MAILJET_API_KEY || '').trim();
  const secretKey = String(env?.MAILJET_SECRET_KEY || '').trim();
  const fromEmail = String(env?.MAILJET_ACCOUNT_EMAIL || DEFAULT_ACCOUNTS_EMAIL).trim();
  const fromName = String(env?.MAILJET_ACCOUNT_NAME || 'Medicsys Pharmacy Accounts').trim();

  if (!apiKey || !secretKey) {
    return {
      ok: false,
      status: 503,
      error: 'Mailjet credentials are not configured on the server.',
    };
  }

  if (!toEmail) {
    return {
      ok: false,
      status: 400,
      error: 'Customer email address is required to deliver the payment invoice.',
    };
  }

  const safeName = escapeHtml(toName || 'Medicsys Customer');
  const safeEmail = escapeHtml(toEmail);
  const safePhone = escapeHtml(customerPhone || 'Provided at checkout');
  const safeRef = escapeHtml(referenceNumber);
  const safeType = escapeHtml(invoiceType);
  const safePaymentId = escapeHtml(razorpayPaymentId || 'Verified');
  const safeOrderId = escapeHtml(razorpayOrderId || '');
  const safeFulfillment = escapeHtml(fulfillmentSummary || invoiceType);
  const formattedDate = escapeHtml(String(createdAt).slice(0, 19).replace('T', ' ') + ' UTC');

  const safeItems = Array.isArray(items) && items.length > 0 ? items : [];
  const itemRowsHtml = safeItems
    .map((item) => {
      const name = escapeHtml(item.name || item.productName || 'Item');
      const subtitle = escapeHtml(item.subtitle || item.categoryName || '');
      const qty = Number(item.quantity || 1);
      const unitPrice = Number(item.unitPriceInr ?? item.price ?? 0);
      const lineTotal = Number(item.lineTotalInr ?? unitPrice * qty);
      return `
        <tr>
          <td class="email-items-cell" style="padding:10px 12px; border-bottom:1px solid #DCECE0; color:#064B32; font-size:14px; word-break:break-word;">
            <strong style="display:block;">${name}</strong>
            ${subtitle ? `<span style="font-size:12px; color:#53665B;">${subtitle}</span>` : ''}
          </td>
          <td class="email-items-cell" style="padding:10px 8px; border-bottom:1px solid #DCECE0; text-align:center; color:#064B32; font-size:14px; white-space:nowrap;">${qty}</td>
          <td class="email-items-cell" style="padding:10px 8px; border-bottom:1px solid #DCECE0; text-align:right; color:#53665B; font-size:14px; white-space:nowrap;">&#8377;${unitPrice.toFixed(2)}</td>
          <td class="email-items-cell" style="padding:10px 12px; border-bottom:1px solid #DCECE0; text-align:right; color:#064B32; font-weight:700; font-size:14px; white-space:nowrap;">&#8377;${lineTotal.toFixed(2)}</td>
        </tr>
      `;
    })
    .join('');

  const itemLinesText = safeItems
    .map((item) => {
      const qty = Number(item.quantity || 1);
      const unitPrice = Number(item.unitPriceInr ?? item.price ?? 0);
      const lineTotal = Number(item.lineTotalInr ?? unitPrice * qty);
      return `- ${item.name || item.productName} x${qty} @ Rs.${unitPrice.toFixed(2)} = Rs.${lineTotal.toFixed(2)}`;
    })
    .join('\n');

  const safeCleanRef = String(referenceNumber || 'RECEIPT').replace(/[^A-Za-z0-9_-]/g, '');
  let inlinedAttachments = [];
  let qrBlockHtml = '';

  if (qrVerifyUrl) {
    const qrPngBase64 = generateQrPngBase64(qrVerifyUrl, {
      scale: 6,
      margin: 3,
      darkRgb: [6, 75, 50],
      lightRgb: [255, 255, 255],
    });
    inlinedAttachments = [
      {
        ContentType: 'image/png',
        Filename: `Medicsys-QR-${safeCleanRef || 'PASS'}.png`,
        ContentID: QR_CID,
        Base64Content: qrPngBase64,
      },
    ];

    qrBlockHtml = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EFF9F0; border:1.5px solid #078A3D; border-radius:16px; margin:18px 0;">
        <tr>
          <td align="center" style="padding:18px 16px;">
            <div style="font-size:12px; font-weight:700; color:#078A3D; text-transform:uppercase; letter-spacing:0.08em; margin-bottom:6px;">
              Delivery &amp; Verification QR Image
            </div>
            <p style="margin:0 0 14px; font-size:13px; color:#53665B; line-height:1.5;">
              Show this QR code image to the Medicsys delivery partner or clinic desk to mark Reference
              <strong style="color:#064B32;">${safeRef}</strong> as Done.
            </p>
            <div style="display:inline-block; background-color:#FFFFFF; padding:10px; border:2px solid #078A3D; border-radius:14px;">
              <img
                src="cid:${QR_CID}"
                alt="Verification QR Code for ${safeRef}"
                width="176"
                height="176"
                style="display:block; width:176px; height:176px; max-width:100%; height:auto; margin:0 auto;"
              />
            </div>
          </td>
        </tr>
      </table>
    `;
  }

  const textPart = [
    `Thank you for your payment to Medicsys Pharmacy!`,
    '',
    `Invoice / Reference: ${referenceNumber}`,
    `Service Type: ${invoiceType}`,
    `Account Name: ${toName || 'Medicsys Customer'}`,
    `Account Email: ${toEmail}`,
    `Phone: ${customerPhone || 'N/A'}`,
    `Razorpay Payment ID: ${razorpayPaymentId || 'Verified'}`,
    razorpayOrderId ? `Razorpay Order ID: ${razorpayOrderId}` : null,
    `Service Details: ${fulfillmentSummary || invoiceType}`,
    '',
    'Items / Services:',
    itemLinesText,
    '',
    `Subtotal: Rs. ${Number(subtotalInr || 0).toFixed(2)}`,
    `${extraFeeLabel}: ${Number(extraFeeInr) === 0 ? 'FREE' : `Rs. ${Number(extraFeeInr).toFixed(2)}`}`,
    `Total Paid: Rs. ${Number(totalInr || 0).toFixed(2)}`,
    qrVerifyUrl
      ? `\nDelivery / Verification QR Image attached inline for Reference ${referenceNumber}. Show this QR image upon delivery or visit.`
      : null,
    '',
    'Thank you for trusting Medicsys Pharmacy — Healthy Life. Happier You.',
    'Accounts Desk: account@medicsyspharmacy.in | Support: support@medicsyspharmacy.in',
  ]
    .filter(Boolean)
    .join('\n');

  const bodyHtml = `
    <table role="presentation" class="email-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px; width:100%; background-color:#FFFFFF; border:1px solid #DCECE0; border-radius:20px; overflow:hidden;">
      <tr>
        <td class="email-header-pad" style="background:linear-gradient(135deg,#064B32 0%,#078A3D 100%); padding:24px 26px; color:#FFFFFF; border-bottom:4px solid #F3272F;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="vertical-align:top;">
                <div style="font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#B8F0B7; margin-bottom:6px;">
                  Medicsys Pharmacy &bull; Accounts &amp; Billing
                </div>
                <h1 class="email-title" style="margin:0 0 6px; font-size:22px; line-height:1.25; color:#FFFFFF;">
                  Payment Confirmed &mdash; Thank You, ${safeName}!
                </h1>
                <p style="margin:0; font-size:14px; color:#EFF9F0; line-height:1.5;">
                  Your payment of <strong>&#8377;${Number(totalInr || 0).toFixed(2)}</strong> via Razorpay is verified. Your PDF invoice is attached.
                </p>
              </td>
              <td align="right" style="vertical-align:top; padding-left:10px;">
                <span style="display:inline-block; background-color:#F3272F; color:#FFFFFF; font-size:11px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase; padding:5px 11px; border-radius:999px; white-space:nowrap;">
                  Paid Invoice
                </span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td class="email-pad" style="padding:24px 26px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse; margin-bottom:16px; background-color:#F8FCF8; border:1px solid #DCECE0; border-radius:14px;">
            <tr>
              <td class="email-stack-cell email-stack-cell--first" style="padding:14px 16px; vertical-align:top; width:50%; word-break:break-word;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#078A3D; margin-bottom:6px;">Account &amp; Customer</div>
                <div style="font-size:14px; font-weight:700; color:#064B32;">${safeName}</div>
                <div style="font-size:13px; color:#53665B; margin-top:2px; overflow-wrap:anywhere;">${safeEmail}</div>
                <div style="font-size:13px; color:#53665B;">${safePhone}</div>
              </td>
              <td class="email-stack-cell" style="padding:14px 16px; vertical-align:top; width:50%; border-left:1px solid #DCECE0; word-break:break-word;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#DE2028; margin-bottom:6px;">Invoice &amp; Payment</div>
                <div style="font-size:13px; color:#064B32;"><strong>Ref:</strong> ${safeRef}</div>
                <div style="font-size:12px; color:#53665B; margin-top:2px;"><strong>Type:</strong> ${safeType}</div>
                <div style="font-size:12px; color:#53665B; overflow-wrap:anywhere;"><strong>Payment ID:</strong> ${safePaymentId}</div>
                ${safeOrderId ? `<div style="font-size:12px; color:#53665B; overflow-wrap:anywhere;"><strong>Order ID:</strong> ${safeOrderId}</div>` : ''}
                <div style="font-size:12px; color:#53665B;"><strong>Date:</strong> ${formattedDate}</div>
              </td>
            </tr>
          </table>

          <div style="background-color:#EFF9F0; border:1px solid #DCECE0; border-radius:12px; padding:12px 16px; margin-bottom:16px; font-size:13px; color:#064B32; line-height:1.5;">
            <strong style="color:#078A3D;">Service / Fulfillment:</strong> ${safeFulfillment}
          </div>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse; border:1px solid #DCECE0; border-radius:12px; overflow:hidden; margin-bottom:16px;">
            <thead>
              <tr style="background-color:#EFF9F0;">
                <th class="email-items-cell" style="padding:10px 12px; text-align:left; font-size:12px; text-transform:uppercase; color:#064B32; border-bottom:1px solid #DCECE0;">Item / Service</th>
                <th class="email-items-cell" style="padding:10px 8px; text-align:center; font-size:12px; text-transform:uppercase; color:#064B32; border-bottom:1px solid #DCECE0;">Qty</th>
                <th class="email-items-cell" style="padding:10px 8px; text-align:right; font-size:12px; text-transform:uppercase; color:#064B32; border-bottom:1px solid #DCECE0;">Rate</th>
                <th class="email-items-cell" style="padding:10px 12px; text-align:right; font-size:12px; text-transform:uppercase; color:#064B32; border-bottom:1px solid #DCECE0;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemRowsHtml}
            </tbody>
          </table>

          <div style="background-color:#F8FCF8; border:1px solid #DCECE0; border-radius:14px; padding:16px; margin-bottom:16px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse; font-size:14px;">
              <tr>
                <td style="padding:4px 0; color:#53665B;">Items / Service Subtotal</td>
                <td style="padding:4px 0; text-align:right; color:#064B32; font-weight:600; white-space:nowrap;">&#8377;${Number(subtotalInr || 0).toFixed(2)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0; color:#53665B;">${escapeHtml(extraFeeLabel)}</td>
                <td style="padding:4px 0; text-align:right; color:${Number(extraFeeInr) === 0 ? '#078A3D' : '#064B32'}; font-weight:700; white-space:nowrap;">${Number(extraFeeInr) === 0 ? 'FREE' : `&#8377;${Number(extraFeeInr).toFixed(2)}`}</td>
              </tr>
              <tr>
                <td style="padding:10px 0 0; border-top:1px solid #DCECE0; font-size:16px; font-weight:800; color:#064B32;">Total Paid (Razorpay)</td>
                <td style="padding:10px 0 0; border-top:1px solid #DCECE0; text-align:right; font-size:16px; font-weight:800; color:#DE2028; white-space:nowrap;">&#8377;${Number(totalInr || 0).toFixed(2)}</td>
              </tr>
            </table>
          </div>

          ${qrBlockHtml}

          <div style="border-left:4px solid #078A3D; padding:10px 14px; background-color:#F8FCF8; border-radius:0 12px 12px 0; margin-bottom:18px;">
            <div style="font-size:14px; font-weight:700; color:#064B32; margin-bottom:4px;">
              A Note of Thanks from Medicsys Pharmacy
            </div>
            <p style="margin:0; font-size:13px; line-height:1.6; color:#53665B;">
              Thank you for choosing Medicsys Pharmacy. Your attached PDF payment invoice contains the complete billing breakdown for your records.
            </p>
          </div>

          <hr style="border:none; border-top:1px solid #DCECE0; margin:18px 0;" />
          <p style="margin:0; font-size:12px; color:#53665B; line-height:1.6;">
            <strong style="color:#064B32;">Medicsys Pharmacy</strong> &bull; Healthy Life. Happier You. &bull; Satanpur Ward Number 01, Chok NH28, Mahadev Asthan, Post Satanpur, Dist. Samastipur, Bihar 848132<br />
            Billing: <a href="mailto:account@medicsyspharmacy.in" style="color:#078A3D; font-weight:600;">account@medicsyspharmacy.in</a> &bull;
            Support: <a href="mailto:support@medicsyspharmacy.in" style="color:#078A3D; font-weight:600;">support@medicsyspharmacy.in</a>
          </p>
        </td>
      </tr>
    </table>
  `;

  const htmlPart = wrapResponsiveEmailDocument({
    title: `Payment Invoice ${referenceNumber} | Medicsys Pharmacy`,
    bodyHtml,
  });

  const pdfBytes = buildPaymentInvoicePdfBytes({
    invoiceType,
    referenceNumber,
    createdAt,
    customerName: toName,
    customerEmail: toEmail,
    customerPhone,
    razorpayPaymentId,
    razorpayOrderId,
    fulfillmentSummary,
    items: safeItems,
    subtotalInr,
    extraFeeLabel,
    extraFeeInr,
    totalInr,
    qrToken: qrToken || (qrVerifyUrl ? referenceNumber : ''),
    qrVerifyUrl,
  });
  const pdfBase64 = uint8ArrayToBase64(pdfBytes);
  const safeFilename = `Medicsys-Invoice-${safeCleanRef || 'RECEIPT'}.pdf`;

  let mjRes;
  try {
    const sendUrl = resolveMailjetSendUrl(request, env);
    mjRes = await fetch(sendUrl, {
      method: 'POST',
      headers: {
        Authorization: encodeBasicAuth(apiKey, secretKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        Messages: [
          {
            From: {
              Email: fromEmail,
              Name: fromName,
            },
            ReplyTo: {
              Email: fromEmail,
              Name: fromName,
            },
            To: [
              {
                Email: toEmail,
                Name: toName || toEmail,
              },
            ],
            Subject: `Payment Invoice ${referenceNumber} — Thank You | Medicsys Pharmacy`,
            TextPart: textPart,
            HTMLPart: htmlPart,
            Attachments: [
              {
                ContentType: 'application/pdf',
                Filename: safeFilename,
                Base64Content: pdfBase64,
              },
            ],
            ...(inlinedAttachments.length > 0 ? { InlinedAttachments: inlinedAttachments } : {}),
          },
        ],
      }),
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: 'Unable to reach Mailjet email service for invoice delivery.',
    };
  }

  const data = await mjRes.json().catch(() => null);
  const msgResult = data?.Messages?.[0];
  if (!mjRes.ok || msgResult?.Status !== 'success') {
    const mailjetDetail =
      msgResult?.Errors?.[0]?.ErrorMessage ||
      data?.ErrorMessage ||
      `Mailjet request failed with status ${mjRes.status}.`;
    return {
      ok: false,
      status: 502,
      error: `Failed to deliver invoice email via Mailjet: ${mailjetDetail}`,
    };
  }

  return {
    ok: true,
    fromEmail,
    filename: safeFilename,
    messageId: msgResult?.To?.[0]?.MessageID || null,
  };
}

export { CONTACT_RECIPIENT_EMAIL };

/**
 * Send a customer contact / medicine enquiry email directly to `raju@medicsyspharmacy.in`.
 */
export async function sendContactEnquiryEmail({
  name,
  contactValue,
  contactType = 'phone',
  message,
  enquiryRef,
  submittedAt = new Date().toISOString(),
  request = null,
  env,
}) {
  const apiKey = String(env?.MAILJET_API_KEY || '').trim();
  const secretKey = String(env?.MAILJET_SECRET_KEY || '').trim();
  const fromEmail = String(env?.MAILJET_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim();
  const fromName = String(env?.MAILJET_FROM_NAME || 'Medicsys Pharmacy').trim();

  if (!apiKey || !secretKey || !fromEmail) {
    return {
      ok: false,
      status: 503,
      error:
        'Enquiry email delivery is temporarily unavailable on the server. Please call or WhatsApp +91 7254063005.',
    };
  }

  const safeName = escapeHtml(name);
  const safeContact = escapeHtml(contactValue);
  const safeRef = escapeHtml(enquiryRef);
  const safeSubmittedAt = escapeHtml(String(submittedAt).slice(0, 19).replace('T', ' ') + ' UTC');
  const safeMessageHtml = escapeHtml(message).replace(/\r?\n/g, '<br />');
  const subjectName = String(name || 'Customer').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);

  const contactHref =
    contactType === 'email'
      ? `mailto:${encodeURIComponent(contactValue)}`
      : `tel:${String(contactValue || '').replace(/[^+\d]/g, '')}`;
  const contactLabel = contactType === 'email' ? 'Customer Email' : 'Customer Phone';

  const textPart = [
    'New Customer Enquiry — Medicsys Pharmacy',
    '',
    `Reference: ${enquiryRef}`,
    `Submitted At: ${String(submittedAt).slice(0, 19).replace('T', ' ')} UTC`,
    `Full Name: ${name}`,
    `${contactLabel}: ${contactValue}`,
    '',
    'Enquiry Message:',
    message,
    '',
    '— Sent from Medicsys Pharmacy Contact Page (medicsyspharmacy.in/contact)',
  ].join('\n');

  const bodyHtml = `
    <table role="presentation" class="email-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:580px; width:100%; background-color:#FFFFFF; border:1px solid #DCECE0; border-radius:20px; overflow:hidden;">
      <tr>
        <td class="email-header-pad" style="background:linear-gradient(135deg,#064B32 0%,#078A3D 100%); padding:22px 26px; border-bottom:4px solid #F3272F;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="vertical-align:middle;">
                <div style="font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#B8F0B7; margin-bottom:6px;">
                  Medicsys Pharmacy &bull; Contact Desk
                </div>
                <div class="email-title" style="font-size:21px; font-weight:800; line-height:1.25; color:#FFFFFF;">
                  New Customer Enquiry
                </div>
              </td>
              <td align="right" style="vertical-align:top;">
                <span style="display:inline-block; background-color:#F3272F; color:#FFFFFF; font-size:11px; font-weight:700; letter-spacing:0.04em; text-transform:uppercase; padding:5px 11px; border-radius:999px; white-space:nowrap;">
                  ${safeRef}
                </span>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td class="email-pad" style="padding:24px 26px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; border-collapse:collapse; background-color:#F8FCF8; border:1px solid #DCECE0; border-radius:14px; margin-bottom:18px;">
            <tr>
              <td style="padding:14px 16px;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#078A3D; margin-bottom:8px;">
                  Customer Details
                </div>
                <div style="font-size:14px; color:#064B32; margin-bottom:4px;">
                  <strong>Name:</strong> ${safeName}
                </div>
                <div style="font-size:14px; color:#064B32; margin-bottom:4px; overflow-wrap:anywhere;">
                  <strong>${escapeHtml(contactLabel)}:</strong>
                  <a href="${escapeHtml(contactHref)}" style="color:#078A3D; font-weight:700; text-decoration:none;">${safeContact}</a>
                </div>
                <div style="font-size:12px; color:#53665B;">
                  <strong>Received:</strong> ${safeSubmittedAt}
                </div>
              </td>
            </tr>
          </table>

          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#EFF9F0; border-left:4px solid #078A3D; border-radius:0 12px 12px 0; margin-bottom:18px;">
            <tr>
              <td style="padding:14px 16px;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#078A3D; margin-bottom:6px;">
                  Message
                </div>
                <div style="font-size:14px; line-height:1.6; color:#064B32; overflow-wrap:anywhere;">
                  ${safeMessageHtml}
                </div>
              </td>
            </tr>
          </table>

          <hr style="border:none; border-top:1px solid #DCECE0; margin:18px 0;" />
          <p style="margin:0; font-size:12px; line-height:1.6; color:#53665B;">
            Delivered from <strong style="color:#064B32;">medicsyspharmacy.in/contact</strong> to
            <a href="mailto:${CONTACT_RECIPIENT_EMAIL}" style="color:#078A3D; font-weight:600;">${CONTACT_RECIPIENT_EMAIL}</a>.
          </p>
        </td>
      </tr>
    </table>
  `;

  const htmlPart = wrapResponsiveEmailDocument({
    title: `Customer Enquiry ${enquiryRef} | Medicsys Pharmacy`,
    bodyHtml,
  });

  const messagePayload = {
    From: {
      Email: fromEmail,
      Name: fromName,
    },
    To: [
      {
        Email: CONTACT_RECIPIENT_EMAIL,
        Name: CONTACT_RECIPIENT_NAME,
      },
    ],
    Subject: `New Pharmacy Enquiry (${enquiryRef}) — ${subjectName}`,
    TextPart: textPart,
    HTMLPart: htmlPart,
  };

  if (contactType === 'email') {
    messagePayload.ReplyTo = {
      Email: contactValue,
      Name: name,
    };
  }

  let mjRes;
  try {
    const sendUrl = resolveMailjetSendUrl(request, env);
    mjRes = await fetch(sendUrl, {
      method: 'POST',
      headers: {
        Authorization: encodeBasicAuth(apiKey, secretKey),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        Messages: [messagePayload],
      }),
    });
  } catch (err) {
    console.error('Contact enquiry email fetch failed:', err);
    return {
      ok: false,
      status: 502,
      error:
        'Unable to deliver your enquiry right now. Please try again shortly or call +91 7254063005.',
    };
  }

  const data = await mjRes.json().catch(() => null);
  const msgResult = data?.Messages?.[0];
  if (!mjRes.ok || msgResult?.Status !== 'success') {
    console.error(
      'Contact enquiry upstream error:',
      msgResult?.Errors?.[0]?.ErrorMessage || data?.ErrorMessage || mjRes.status
    );
    return {
      ok: false,
      status: 502,
      error:
        'Unable to deliver your enquiry right now. Please try again shortly or call +91 7254063005.',
    };
  }

  return {
    ok: true,
    recipient: CONTACT_RECIPIENT_EMAIL,
    messageId: msgResult?.To?.[0]?.MessageID || null,
  };
}
