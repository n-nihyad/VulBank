const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const logo = readFileSync(join(__dirname, "vulbank-logo.png")).toString("base64");
const colors = {
  canvas: "#F5F7F3", surface: "#FFFFFF", forest: "#123D35", light: "#DCEFE7",
  border: "#D3DDD6", text: "#172A24", secondary: "#53665E", gold: "#DCC992",
};
const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value) => String(value).replace(/[&<>"']/g, (character) => entities[character]);

module.exports = function transactionalEmail({ preview, category, heading, introduction, fields, nextStep }) {
  const fieldRows = fields.map(({ label, value }) => `
    <tr><td style="padding:10px 16px 2px;color:${colors.secondary};font-size:13px;line-height:20px;">${escape(label)}</td></tr>
    <tr><td style="padding:0 16px 10px;font-size:16px;line-height:24px;font-weight:bold;overflow-wrap:anywhere;word-break:break-word;">${escape(value)}</td></tr>`).join("");
  const html = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(heading)} | VulBank</title>
<style>@media(max-width:480px){.email-gutter{padding:12px!important}.email-section{padding:22px!important}.email-heading{font-size:27px!important;line-height:34px!important}}</style>
</head><body style="margin:0;padding:0;background:${colors.canvas};color:${colors.text};font-family:Arial,Helvetica,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escape(preview)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${colors.canvas}">
<tr><td class="email-gutter" align="center" style="padding:32px 16px;">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${colors.surface}" style="max-width:600px;border:1px solid ${colors.border};border-radius:20px;">
  <tr><td class="email-section" bgcolor="${colors.forest}" style="padding:22px 32px;border-radius:19px 19px 0 0;">
    <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
      <td width="48"><img src="cid:vulbank-logo" width="40" height="40" alt="" style="display:block;border:0;border-radius:9px;"></td>
      <td style="color:#FFFFFF;font-size:22px;line-height:30px;font-weight:bold;">VulBank</td>
    </tr></table>
  </td></tr>
  <tr><td bgcolor="${colors.gold}" height="4" style="font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td class="email-section" style="padding:32px;">
    <p style="margin:0 0 8px;color:${colors.forest};font-size:13px;line-height:20px;font-weight:bold;">${escape(category)}</p>
    <h1 class="email-heading" style="margin:0 0 12px;font-size:32px;line-height:39px;">${escape(heading)}</h1>
    <p style="margin:0 0 22px;color:${colors.secondary};font-size:16px;line-height:25px;">${escape(introduction)}</p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${colors.canvas}" style="border:1px solid ${colors.border};border-radius:12px;table-layout:fixed;">
      ${fieldRows}
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:18px;">
      <tr><td bgcolor="${colors.light}" style="padding:16px;border-radius:12px;">
        <p style="margin:0 0 4px;color:${colors.forest};font-size:15px;line-height:22px;font-weight:bold;">${escape(nextStep.title)}</p>
        <p style="margin:0;font-size:15px;line-height:23px;">${escape(nextStep.description)}</p>
      </td></tr>
    </table>
  </td></tr>
  <tr><td class="email-section" style="padding:18px 32px;border-top:1px solid ${colors.border};color:${colors.secondary};font-size:13px;line-height:20px;">VulBank · Thông báo tài khoản</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
  const text = [
    introduction, "", ...fields.map(({ label, value }) => `${label}: ${value}`), "", nextStep.description,
  ].join("\n");
  return { html, text, attachments: [{ filename: "vulbank-logo.png", content: logo, content_id: "vulbank-logo" }] };
};
