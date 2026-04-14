# AIWA Auto-Forward — Node.js Version

## Setup (5 minutes)

### Step 1: Install dependencies
```
npm install
```

### Step 2: Add your Groq API key
Open `index.js` and find this line:
```
groq_api_key: 'YOUR_GROQ_API_KEY_HERE',
```
Replace with your actual Groq key.

### Step 3: First run — get group IDs
```
node index.js
```
- A QR code will appear
- Open WhatsApp on your phone
- Settings → Linked Devices → Link a Device
- Scan the QR code

After connecting, the console will show ALL your WhatsApp groups with their IDs like:
```
1. "TaxiLA & Wah Group"
   ID: 120363XXXXXX@g.us

2. "FGEHA F14/15"
   ID: 120363YYYYYY@g.us
```

### Step 4: Configure groups and contacts
Open `index.js`, find CONFIG and fill in:
```js
selected_groups: [
  '120363XXXXXX@g.us',   // TaxiLA & Wah Group
  '120363YYYYYY@g.us',   // FGEHA F14/15
],

selected_contacts: [
  '923001234567@c.us',   // Your number (92 + number without 0)
],
```

### Step 5: Run again
```
node index.js
```

Now it will:
- Monitor only your selected groups
- Score every new message with Groq AI
- Forward messages scoring 70+ to your contacts
- Track sender probability over 15 days
- Limit to 100 forwards per day

## Settings (in index.js CONFIG)

| Setting | Default | Description |
|---|---|---|
| forward_threshold | 70 | Min AI score to forward |
| probability_threshold | 50 | Min sender probability % |
| min_messages | 15 | Messages needed before prob check |
| allow_new_senders | true | Forward new senders on score alone |
| max_forwards_per_day | 100 | Daily limit |

## Run in background (Windows)

Install pm2:
```
npm install -g pm2
pm2 start index.js --name aiwa
pm2 save
pm2 startup
```

## Troubleshooting

**QR code not appearing:** Delete `.wwebjs_auth` folder and run again

**Messages not forwarding:** Check console — it shows every decision and reason

**Contact ID format:** 923001234567@c.us (92 = Pakistan code, then number without leading 0)
