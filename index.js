/**
 * AIWA Auto-Forward — Node.js version
 * Uses whatsapp-web.js to monitor WhatsApp groups and auto-forward messages
 * 
 * HOW IT WORKS:
 * 1. Scans selected groups for new messages
 * 2. AI scores each message (Groq)
 * 3. Score >= threshold → forward to selected contacts
 * 4. Sender probability tracking (15 days)
 */

'use strict';

const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode  = require('qrcode-terminal');
const qrcodeImg = require('qrcode');
const fetch   = require('node-fetch');
const fs      = require('fs');
const path    = require('path');

// ─────────────────────────────────────────────────────────────
// CONFIG — Edit these values
// ─────────────────────────────────────────────────────────────
const CONFIG = {
  // Groq API key
  groq_api_key: 'YOUR_GROQ_API_KEY_HERE',
  groq_model:   'llama-3.3-70b-versatile',

  // Forwarding thresholds
  forward_threshold:    70,   // AI score >= this to forward
  probability_threshold: 50,  // sender probability >= this (after history builds)
  min_messages:         15,   // messages needed before probability gate applies
  allow_new_senders:    true, // forward new senders on score alone

  // Limits
  max_forwards_per_day: 100,
  check_interval_ms:    10 * 60 * 1000, // check every 10 minutes

  // Groups to monitor — fill after first run (use group IDs from console)
  // Format: ['120363XXXXXX@g.us', '120363YYYYYY@g.us']
  selected_groups: [],

  // Contacts to forward to — fill after first run
  // Format: ['923001234567@c.us'] or use name: ['923001234567@c.us']
  selected_contacts: [],

  // Data file to persist state
  data_file: './aiwa_data.json',
};

// ─────────────────────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────────────────────
let state = {
  last_seen_map:    {},  // groupId -> last messageId seen
  sender_history:   {},  // 'groupId|senderId' -> [{ts, score}]
  forwarded_today:  0,
  last_fwd_date:    '',
  forwarded_hashes: {}, // contentHash -> ts (7-day dedup)
};

function loadState() {
  try {
    if (fs.existsSync(CONFIG.data_file)) {
      state = { ...state, ...JSON.parse(fs.readFileSync(CONFIG.data_file, 'utf8')) };
      console.log('[AIWA] State loaded from', CONFIG.data_file);
    }
  } catch (_) {}
}

function saveState() {
  try { fs.writeFileSync(CONFIG.data_file, JSON.stringify(state, null, 2)); }
  catch (e) { console.error('[AIWA] Could not save state:', e.message); }
}

// ─────────────────────────────────────────────────────────────
// DAILY COUNTER
// ─────────────────────────────────────────────────────────────
function getDailyCount() {
  const today = new Date().toDateString();
  if (state.last_fwd_date !== today) {
    state.forwarded_today = 0;
    state.last_fwd_date   = today;
  }
  return state.forwarded_today;
}

function incrementDailyCount() {
  getDailyCount(); // ensure reset if new day
  state.forwarded_today++;
  saveState();
  return state.forwarded_today;
}

// ─────────────────────────────────────────────────────────────
// DUPLICATE DETECTION (7-day hash guard)
// ─────────────────────────────────────────────────────────────
function contentHash(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\w\u0600-\u06FF]/g, '')
    .trim()
    .slice(0, 64);
}

function isDuplicate(text) {
  const hash = contentHash(text);
  if (!hash || hash.length < 8) return false;
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return !!(state.forwarded_hashes[hash] && state.forwarded_hashes[hash] > cutoff);
}

function recordHash(text) {
  const hash = contentHash(text);
  if (hash && hash.length >= 8) {
    state.forwarded_hashes[hash] = Date.now();
    // Cleanup old hashes
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const h of Object.keys(state.forwarded_hashes)) {
      if (state.forwarded_hashes[h] < cutoff) delete state.forwarded_hashes[h];
    }
  }
}

// ─────────────────────────────────────────────────────────────
// SENDER PROBABILITY (15-day history)
// ─────────────────────────────────────────────────────────────
function getSenderKey(groupId, senderId) {
  const id = (senderId || '').toLowerCase().replace(/@c\.us$|@s\.whatsapp\.net$/i, '').trim();
  return `${groupId}|${id}`;
}

function recordSenderMessage(groupId, senderId, score) {
  const key = getSenderKey(groupId, senderId);
  if (!state.sender_history[key]) state.sender_history[key] = [];
  const cutoff = Date.now() - 15 * 24 * 60 * 60 * 1000;
  // Add new message
  state.sender_history[key].push({ ts: Date.now(), score });
  // Prune old messages
  state.sender_history[key] = state.sender_history[key].filter(m => m.ts > cutoff);
}

function getSenderStats(groupId, senderId) {
  const key = getSenderKey(groupId, senderId);
  const cutoff = Date.now() - 15 * 24 * 60 * 60 * 1000;
  const history = (state.sender_history[key] || []).filter(m => m.ts > cutoff);
  const total = history.length;
  const high  = history.filter(m => m.score >= 40).length;
  const probability = total > 0 ? Math.round((high / total) * 1000) / 10 : 0;
  return { total, high, probability };
}

// ─────────────────────────────────────────────────────────────
// SENSITIVE CONTENT DETECTION
// ─────────────────────────────────────────────────────────────
const SENSITIVE_PATTERNS = [
  /baloch/i, /baluchistan/i, /afghanistan|afghan/i, /\bindia\b|\bindian\b/i,
  /kashmir/i, /militant|terrorist|attack|bomb|blast|kill(?:ing|ed|s)|shoot(?:ing|er)/i,
  /army\s+operation|military\s+operation/i, /ptm\b|ttp\b|bla\b|brf\b/i,
];
function isSensitive(text) {
  return SENSITIVE_PATTERNS.some(p => p.test(String(text || '')));
}

// ─────────────────────────────────────────────────────────────
// AI SCORING (Groq)
// ─────────────────────────────────────────────────────────────
function buildPrompt(text) {
  return `You are a message classifier for a WhatsApp monitoring system in Pakistan.

Analyze and return ONLY valid JSON:
{"score":0-100,"category":"taxi|property|job|price|alert|service|news|social|spam|other","riskLabel":"normal|sensitive","reason":"one line"}

Score guide:
70-100: actionable (taxi/ride, property, jobs, prices, urgent alerts)
40-69: somewhat relevant
0-39: low value (greetings, religious, jokes, reactions)

riskLabel = sensitive if: Balochistan, Afghanistan, India, Kashmir, military, militants

Message:
${text}`;
}

async function scoreWithGroq(text) {
  try {
    const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${CONFIG.groq_api_key}`,
      },
      body: JSON.stringify({
        model: CONFIG.groq_model,
        messages: [{ role: 'user', content: buildPrompt(text) }],
        temperature: 0.0,
        max_tokens: 100,
      }),
    });
    if (!resp.ok) return { score: 55, riskLabel: 'normal', error: `HTTP ${resp.status}` };
    const data    = await resp.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const obj     = JSON.parse(content.replace(/```json|```/g, '').trim());
    if (typeof obj.score === 'number') {
      return { score: obj.score, riskLabel: obj.riskLabel || 'normal', reason: obj.reason };
    }
    return { score: 55, riskLabel: 'normal', error: 'parse_failed' };
  } catch (e) {
    return { score: 55, riskLabel: 'normal', error: e.message };
  }
}

// ─────────────────────────────────────────────────────────────
// DECISION LOGIC
// ─────────────────────────────────────────────────────────────
function shouldForward(text, score, riskLabel, groupId, senderId) {
  // Quality check
  if (!text || text.trim().length < 10) return { forward: false, reason: 'too_short' };

  // Sensitive → skip (don't auto-forward)
  if (riskLabel === 'sensitive' || isSensitive(text))
    return { forward: false, reason: 'sensitive_content' };

  // Score gate
  if (score < CONFIG.forward_threshold)
    return { forward: false, reason: `score_${score}_below_${CONFIG.forward_threshold}` };

  // Sender history
  const stats    = getSenderStats(groupId, senderId);
  const isNew    = stats.total < CONFIG.min_messages;

  if (isNew) {
    if (CONFIG.allow_new_senders)
      return { forward: true, reason: `new_sender_score_${score}` };
    return { forward: false, reason: `new_sender_${stats.total}/${CONFIG.min_messages}_msgs` };
  }

  // Probability gate
  if (stats.probability < CONFIG.probability_threshold)
    return { forward: false, reason: `prob_${stats.probability.toFixed(1)}%_below_${CONFIG.probability_threshold}%` };

  return {
    forward: true,
    reason: `score_${score}_prob_${stats.probability.toFixed(1)}%_total_${stats.total}`,
  };
}

// ─────────────────────────────────────────────────────────────
// FORMAT FORWARD MESSAGE
// ─────────────────────────────────────────────────────────────
function buildForwardBody(msg, groupName, senderName, score) {
  const d = new Date(msg.timestamp * 1000);
  const dateStr = d.toLocaleDateString('en-PK', { day: '2-digit', month: 'short' });
  const timeStr = d.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: false });
  return [
    `📩 ${groupName}`,
    `👤 ${senderName} · ${dateStr} ${timeStr}`,
    `🤖 Score: ${score}/100`,
    '',
    msg.body || '',
  ].join('\n');
}

// ─────────────────────────────────────────────────────────────
// WHATSAPP CLIENT SETUP
// ─────────────────────────────────────────────────────────────
const client = new Client({
  authStrategy: new LocalAuth({ dataPath: './.wwebjs_auth' }),
  puppeteer: {
    headless: False,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  },
});

// ─────────────────────────────────────────────────────────────
// MAIN MESSAGE HANDLER
// ─────────────────────────────────────────────────────────────
client.on('message', async (msg) => {
  try {
    // Only process group messages
    if (!msg.from.endsWith('@g.us')) return;
    const groupId = msg.from;

    // Only monitor selected groups (if configured)
    if (CONFIG.selected_groups.length > 0 && !CONFIG.selected_groups.includes(groupId)) return;

    // Skip non-text messages
    const text = (msg.body || '').trim();
    if (!text || text.length < 10) return;

    const senderId   = msg.author || msg.from;
    const chat       = await msg.getChat();
    const groupName  = chat.name || groupId;
    const contact    = await msg.getContact();
    const senderName = contact.pushname || contact.name || senderId;

    console.log(`\n[AIWA] New message in "${groupName}"`);
    console.log(`  From: ${senderName}`);
    console.log(`  Text: ${text.slice(0, 80)}${text.length > 80 ? '…' : ''}`);

    // Daily limit check
    if (getDailyCount() >= CONFIG.max_forwards_per_day) {
      console.log(`  → Daily limit reached (${getDailyCount()}/${CONFIG.max_forwards_per_day})`);
      return;
    }

    // Duplicate check
    if (isDuplicate(text)) {
      console.log(`  → Duplicate content — skipping`);
      return;
    }

    // Score with AI
    console.log(`  → Scoring with Groq...`);
    const aiResult = await scoreWithGroq(text);
    console.log(`  → Score: ${aiResult.score}/100 | Risk: ${aiResult.riskLabel}`);

    // Record for probability tracking
    recordSenderMessage(groupId, senderId, aiResult.score);

    // Decision
    const decision = shouldForward(text, aiResult.score, aiResult.riskLabel, groupId, senderId);
    console.log(`  → Decision: ${decision.forward ? 'FORWARD' : 'SKIP'} (${decision.reason})`);

    if (!decision.forward) {
      saveState();
      return;
    }

    // Forward to all selected contacts
    if (CONFIG.selected_contacts.length === 0) {
      console.log(`  → No contacts configured — skipping forward`);
      saveState();
      return;
    }

    const body = buildForwardBody(msg, groupName, senderName, aiResult.score);
    let forwarded = 0;

    for (const contactId of CONFIG.selected_contacts) {
      try {
        await client.sendMessage(contactId, body);
        console.log(`  → ✅ Forwarded to ${contactId}`);
        forwarded++;
        // Small delay between contacts
        await new Promise(r => setTimeout(r, 2000));
      } catch (e) {
        console.error(`  → ❌ Failed to forward to ${contactId}:`, e.message);
      }
    }

    if (forwarded > 0) {
      recordHash(text);
      incrementDailyCount();
      console.log(`  → Total forwarded: ${getDailyCount()}/${CONFIG.max_forwards_per_day} today`);
    }

    saveState();

  } catch (e) {
    console.error('[AIWA] Message handler error:', e.message);
  }
});

// ─────────────────────────────────────────────────────────────
// STARTUP
// ─────────────────────────────────────────────────────────────
client.on('qr', async (qr) => {
  console.log('\n[AIWA] QR Code ready!\n');

  // Show in terminal
  qrcode.generate(qr, { small: true });

  // Save as image file
  try {
    await qrcodeImg.toFile('./qr.png', qr, { width: 400 });
    console.log('\n✅ QR image saved as: qr.png');
    console.log('   Open qr.png and scan with WhatsApp\n');
  } catch (_) {}

  console.log('WhatsApp → Settings → Linked Devices → Link a Device → Scan QR\n');
});

client.on('ready', async () => {
  console.log('\n[AIWA] ✅ WhatsApp connected!\n');

  // List all groups so user can find their group IDs
  if (CONFIG.selected_groups.length === 0) {
    console.log('[AIWA] No groups configured. Listing your WhatsApp groups:\n');
    const chats = await client.getChats();
    const groups = chats.filter(c => c.isGroup);
    groups.forEach((g, i) => {
      console.log(`  ${i + 1}. "${g.name}"`);
      console.log(`     ID: ${g.id._serialized}`);
    });
    console.log('\n[AIWA] Copy the group ID(s) you want to monitor into CONFIG.selected_groups');
    console.log('[AIWA] Copy contact ID(s) into CONFIG.selected_contacts\n');
    console.log('[AIWA] Contact ID format: 923001234567@c.us (92 + number without 0)\n');
  }

  // List contacts info
  if (CONFIG.selected_contacts.length === 0) {
    console.log('[AIWA] To find contact IDs, check the group list above or use format:');
    console.log('  923001234567@c.us  (country code 92 + number without leading 0)\n');
  }

  console.log('[AIWA] Monitoring started. Waiting for messages...');
  console.log(`[AIWA] Settings: score>=${CONFIG.forward_threshold} | prob>=${CONFIG.probability_threshold}% | daily_limit=${CONFIG.max_forwards_per_day}\n`);
});

client.on('auth_failure', (msg) => {
  console.error('[AIWA] Auth failed:', msg);
});

client.on('disconnected', (reason) => {
  console.log('[AIWA] Disconnected:', reason);
  console.log('[AIWA] Restarting in 5 seconds...');
  setTimeout(() => client.initialize(), 5000);
});

// ─────────────────────────────────────────────────────────────
// INIT
// ─────────────────────────────────────────────────────────────
loadState();
console.log('[AIWA] Starting WhatsApp client...');
console.log('[AIWA] This may take 30-60 seconds on first run\n');
client.initialize();

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[AIWA] Saving state and shutting down...');
  saveState();
  process.exit(0);
});
