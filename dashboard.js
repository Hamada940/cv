const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const ioClient = require('socket.io-client');
const crypto = require('crypto');
const axios = require('axios');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

// ============================================================
// CONFIGURATION
// ============================================================
const ECDSA_PRIVATE_JWK = {
    crv: "P-256",
    d: "x5vpowfSzCjS0zZWAyzGewCQaLyyY8Vw7mzmWBR6loQ",
    ext: true,
    key_ops: ["sign"],
    kty: "EC",
    x: "qTRfCjqGW_x785-DlpdIYoZm0be-t8j908YBMwYDpXU",
    y: "4wOAjBiaTtS_BJtNlix8mRtyv_7ONEYHsBAXcSCyELU"
};

const ECDSA_PUBLIC_JWK = {
    crv: "P-256",
    ext: true,
    key_ops: ["verify"],
    kty: "EC",
    x: "qTRfCjqGW_x785-DlpdIYoZm0be-t8j908YBMwYDpXU",
    y: "4wOAjBiaTtS_BJtNlix8mRtyv_7ONEYHsBAXcSCyELU"
};

const DASHBOARD_USERNAME = 'vine';
const DASHBOARD_PASSWORD = 'ChangeMe123!';

const SUPPORTED_COUNTRIES = ['ca', 'us', 'uk', 'de', 'fr', 'it', 'es', 'jp', 'au'];
const DEFAULT_COUNTRY = 'ca';
const APP_VERSION = '4.5.0';
const DEVICE_NAME = 'cat-dashboard-v4';

// API endpoints - CORRECTED
const API_URL = 'https://api.v-helper.com';
const API_FALLBACK_URL = 'https://api.vinehelper.ovh';
const WS_URL = 'wss://api.v-helper.com';
const WS_FALLBACK_URL = 'wss://api.vinehelper.ovh';

const TELEGRAM_BOT_TOKEN = '8642439225:AAFc2wuBefKvCZ9xsG6UKxO-syYBDEhC3rY';
const TELEGRAM_CHAT_ID = '51622492';

const DATA_DIR = path.join(__dirname, 'data');
const KEYWORDS_FILE = path.join(DATA_DIR, 'keywords.json');
const UNPINNED_FILE = path.join(DATA_DIR, 'unpinned.json');
const BOOKMARKS_FILE = path.join(DATA_DIR, 'bookmarks.json');
const HIDDEN_FILE = path.join(DATA_DIR, 'hidden.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const COMMUNITY_KEYWORDS_FILE = path.join(DATA_DIR, 'community_keywords.json');
const IDENTITY_FILE = path.join(DATA_DIR, 'identity.json');
const IDENTITY_HISTORY_FILE = path.join(DATA_DIR, 'identity_history.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ============================================================
// IDENTITY MANAGER
// ============================================================
class IdentityManager {
    constructor() {
        this.currentIdentity = null;
        this.history = [];
        this.useFallback = false;
        this.loadIdentity();
        this.loadHistory();
    }

    loadIdentity() {
        try {
            if (fs.existsSync(IDENTITY_FILE)) {
                const raw = fs.readFileSync(IDENTITY_FILE, 'utf8');
                this.currentIdentity = JSON.parse(raw);
                console.log('[Identity] Loaded current identity:', this.currentIdentity.uuid);
            }
        } catch (e) {
            console.error('[Identity] Failed to load identity:', e.message);
        }
    }

    loadHistory() {
        try {
            if (fs.existsSync(IDENTITY_HISTORY_FILE)) {
                const raw = fs.readFileSync(IDENTITY_HISTORY_FILE, 'utf8');
                this.history = JSON.parse(raw);
            }
        } catch (e) {
            console.error('[Identity] Failed to load history:', e.message);
        }
    }

    saveIdentity(identity) {
        try {
            fs.writeFileSync(IDENTITY_FILE, JSON.stringify(identity, null, 2), 'utf8');
            this.currentIdentity = identity;
            console.log('[Identity] Saved new identity:', identity.uuid);
        } catch (e) {
            console.error('[Identity] Failed to save identity:', e.message);
        }
    }

    saveHistory() {
        try {
            fs.writeFileSync(IDENTITY_HISTORY_FILE, JSON.stringify(this.history, null, 2), 'utf8');
        } catch (e) {
            console.error('[Identity] Failed to save history:', e.message);
        }
    }

    getApiUrl() {
        return this.useFallback ? API_FALLBACK_URL : API_URL;
    }

    getWsUrl() {
        return this.useFallback ? WS_FALLBACK_URL : WS_URL;
    }

    toggleFallback() {
        this.useFallback = !this.useFallback;
        console.log(`[Identity] ${this.useFallback ? 'Using FALLBACK' : 'Using MAIN'} API/WS endpoints`);
        return this.useFallback;
    }

    async generateNewIdentity(country = DEFAULT_COUNTRY) {
        try {
            // Use hardcoded keys that work with VHelper
            const privateKey = ECDSA_PRIVATE_JWK;
            const publicKey = ECDSA_PUBLIC_JWK;

            const uuid = crypto.randomUUID();

            const identity = {
                uuid,
                privateKey,
                publicKey,
                country,
                deviceName: `cat-dashboard-${Date.now()}`,
                createdAt: new Date().toISOString()
            };

            await this.registerIdentity(identity);

            this.history.push({
                uuid,
                country,
                createdAt: identity.createdAt,
                retiredAt: null
            });
            if (this.history.length > 50) this.history.shift();

            this.saveIdentity(identity);
            this.saveHistory();

            return identity;

        } catch (error) {
            console.error('[Identity] Failed to generate new identity:', error.message);
            throw new Error(`Identity generation failed: ${error.message}`);
        }
    }

    async registerIdentity(identity) {
        const privateKeyJwk = ECDSA_PRIVATE_JWK;
        const publicKeyJwk = ECDSA_PUBLIC_JWK;

        const content = {
            api_version: 5,
            app_version: APP_VERSION,
            action: 'get_uuid',
            country: identity.country,
            cid: crypto.createHash('sha256').update(`${identity.country}${identity.uuid}`).digest('hex')
        };

        const dataString = JSON.stringify(content);
        const signature = signECDSA(privateKeyJwk, dataString);

        const payload = {
            ...content,
            s: signature,
            pk: publicKeyJwk
        };

        const apiUrl = this.getApiUrl();
        const response = await axios.post(apiUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000
        });

        if (response.data?.ok !== 'ok') {
            throw new Error(response.data?.error || 'UUID registration failed');
        }

        identity.privateKey = privateKeyJwk;
        identity.publicKey = publicKeyJwk;

        return response.data;
    }

    getCurrentIdentity() {
        return this.currentIdentity;
    }

    getHistory() {
        return this.history;
    }

    retireIdentity(uuid) {
        const entry = this.history.find(h => h.uuid === uuid);
        if (entry) {
            entry.retiredAt = new Date().toISOString();
            this.saveHistory();
            return true;
        }
        return false;
    }

    switchToIdentity(uuid) {
        const entry = this.history.find(h => h.uuid === uuid);
        if (!entry) return false;
        return this.generateNewIdentity(entry.country);
    }
}

const identityManager = new IdentityManager();

// ============================================================
// DATA LOADERS
// ============================================================
function loadJSON(file, fallback) {
    try {
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        console.error(`Failed to load ${path.basename(file)}:`, e.message);
    }
    return fallback;
}

function saveJSON(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

let pinnedKeywords = loadJSON(KEYWORDS_FILE, []);
let unpinnedAsins = loadJSON(UNPINNED_FILE, []);
let bookmarkedItems = loadJSON(BOOKMARKS_FILE, []);
let hiddenItems = loadJSON(HIDDEN_FILE, []);
let communityKeywords = loadJSON(COMMUNITY_KEYWORDS_FILE, [
    { name: '🔥 Trending', keywords: ['gaming', 'keyboard', 'mouse', 'monitor'] },
    { name: '🏠 Home', keywords: ['kitchen', 'bedding', 'furniture', 'decor'] },
    { name: '💻 Tech', keywords: ['usb', 'cable', 'adapter', 'charger'] },
    { name: '👶 Baby', keywords: ['baby', 'toy', 'stroller', 'diaper'] }
]);

let dashboardSettings = loadJSON(SETTINGS_FILE, {
    theme: 'dark',
    columns: 12,
    country: DEFAULT_COUNTRY,
    autoPinHighETV: true,
    autoPinKeywords: true,
    enableTelegram: true,
    enableWebhooks: false,
    webhookUrl: '',
    webhookSecret: ''
});

// ============================================================
// GLOBAL STATE
// ============================================================
const allItems = [];
const activityLog = [];
let countrySockets = {};
let countryConnected = {};
let countryUuids = {};

// ============================================================
// EXPRESS SETUP
// ============================================================
const app = express();
app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
}));
app.use(cors());
app.use(compression());
app.use(morgan('combined'));
app.use(express.json({ limit: '10mb' }));

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 500,
    message: 'Too many requests'
});
app.use('/api/', limiter);

const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    pingTimeout: 60000,
    pingInterval: 25000
});

// ============================================================
// AUTH MIDDLEWARE
// ============================================================
function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.split(/\s+/).pop() || '';
    try {
        const decoded = Buffer.from(token, 'base64').toString();
        const [user, pass] = decoded.split(':');
        if (user === DASHBOARD_USERNAME && pass === DASHBOARD_PASSWORD) {
            return next();
        }
    } catch (e) {}
    res.set('WWW-Authenticate', 'Basic realm="VHelper Dashboard"');
    res.status(401).send('Authentication required');
}

app.use('/', requireAuth);
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
// SIGNATURE HELPERS
// ============================================================
function signECDSA(privateKeyJwk, dataString) {
    const privateKey = crypto.createPrivateKey({ key: privateKeyJwk, format: 'jwk' });
    const sign = crypto.createSign('SHA256');
    sign.update(dataString);
    sign.end();
    const rawSignature = sign.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' });
    return rawSignature.toString('base64');
}

function getCID(country, customerId) {
    return crypto.createHash('sha256').update(`${country}${customerId}`).digest('hex');
}

function generateRandomCustomerId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let id = 'A';
    for (let i = 0; i < 13; i++) id += chars[Math.floor(Math.random() * chars.length)];
    return id;
}

async function registerNewUUID(country, customerId, privateKeyJwk) {
    const content = {
        api_version: 5,
        app_version: APP_VERSION,
        action: 'get_uuid',
        country: country,
        cid: getCID(country, customerId)
    };
    const dataString = JSON.stringify(content);
    const signature = signECDSA(privateKeyJwk || ECDSA_PRIVATE_JWK, dataString);
    const payload = { ...content, s: signature, pk: ECDSA_PUBLIC_JWK };

    const apiUrl = identityManager.getApiUrl();
    const response = await axios.post(apiUrl, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 15000
    });

    if (response.data && response.data.ok === 'ok' && response.data.uuid) {
        return response.data.uuid;
    } else {
        throw new Error(response.data?.error || 'UUID registration failed');
    }
}

async function getOrCreateUUID(country) {
    const identity = identityManager.getCurrentIdentity();
    if (identity && identity.uuid) {
        countryUuids[country] = {
            uuid: identity.uuid,
            customerId: identity.uuid,
            privateKey: ECDSA_PRIVATE_JWK
        };
        return countryUuids[country];
    }

    const uuid = crypto.randomUUID();
    const result = { 
        uuid, 
        customerId: uuid, 
        country, 
        created: Date.now(),
        privateKey: ECDSA_PRIVATE_JWK
    };
    
    try {
        const content = {
            api_version: 5,
            app_version: APP_VERSION,
            action: 'get_uuid',
            country: country,
            cid: getCID(country, uuid)
        };
        const dataString = JSON.stringify(content);
        const signature = signECDSA(ECDSA_PRIVATE_JWK, dataString);
        const payload = { ...content, s: signature, pk: ECDSA_PUBLIC_JWK };
        
        const apiUrl = identityManager.getApiUrl();
        const response = await axios.post(apiUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000
        });
        
        if (response.data?.ok === 'ok' && response.data.uuid) {
            result.uuid = response.data.uuid;
        }
    } catch (e) {
        console.warn('[UUID] Registration warning:', e.message);
    }
    
    countryUuids[country] = result;
    return result;
}

// ============================================================
// ITEM PROCESSING
// ============================================================
function normalizeQueue(queue) {
    const q = String(queue || '').toLowerCase().replace(/\s+/g, '_');
    if (q.includes('afa') || q.includes('last')) return 'last_chance';
    if (q.includes('ai') || q.includes('encore')) return 'encore';
    if (q.includes('all')) return 'all_items';
    if (q.includes('potluck') || q.includes('rfy')) return 'potluck';
    return q;
}

function extractProduct(data, country) {
    const item = data.item || data.product || data;
    const queue = normalizeQueue(item.queue || item.queueType || data.queue);

    return {
        queue,
        title: item.title || item.name || 'Unknown Product',
        asin: item.asin || item.parentAsin || 'N/A',
        price: item.price || item.etv || item.retail || 'N/A',
        etv: item.etv || item.price || 'N/A',
        brand: item.brand || item.byLine || item.seller || 'Unknown',
        date: item.date || item.createdAt || new Date().toISOString(),
        img_url: item.img_url || item.imageUrl || item.image || item.img || null,
        additional_images: item.additional_images || item.images || [],
        enrollment_guid: item.enrollment_guid || item.enrollmentGuid || '',
        is_parent_asin: item.is_parent_asin === true || item.is_parent_asin === "true",
        is_pre_release: item.is_pre_release === true || item.is_pre_release === "true",
        unavailable: !!item.unavailable || !!item.unavailableItem,
        variants: item.variants || [],
        limited: item.limited || false,
        coupon: item.coupon || '',
        discount: item.discount || '',
        stars: item.stars || '',
        reviewers: item.reviewers || '',
        shipping_country: item.shipping_country || '',
        taxValue: item.taxValue || '',
        productSiteLaunchDate: item.productSiteLaunchDate || '',
        promotionId: item.promotionId || '',
        purchasePolicyCode: item.purchasePolicyCode || '',
        country: country || DEFAULT_COUNTRY,
        flagged: false
    };
}

function matchesAnyKeyword(title, keywordsList) {
    const lower = String(title || '').toLowerCase();
    return keywordsList.some(k => lower.includes(k.toLowerCase()));
}

function broadcastItem(item) {
    if (!item.title || item.title === 'Unknown Product') return;
    allItems.unshift(item);
    if (allItems.length > 2000) allItems.pop();
    io.emit('newItem', item);
    
    if (dashboardSettings.autoPinKeywords && pinnedKeywords.length > 0) {
        if (matchesAnyKeyword(item.title, pinnedKeywords)) {
            item.highlight = true;
        }
    }

    if (dashboardSettings.enableTelegram && pinnedKeywords.length > 0) {
        if (matchesAnyKeyword(item.title, pinnedKeywords)) {
            sendTelegramAlert(item);
        }
    }

    if (dashboardSettings.enableWebhooks && dashboardSettings.webhookUrl) {
        fireWebhook(item);
    }

    addActivity('new_item', item);
}

function addActivity(type, data) {
    const event = { type, data, date: new Date().toISOString() };
    activityLog.unshift(event);
    if (activityLog.length > 1000) activityLog.pop();
    io.emit('activity', event);
}

// ============================================================
// TELEGRAM ALERTS
// ============================================================
async function sendTelegramAlert(item) {
    try {
        const message = `🚨 *VHelper Alert* 🚨\n\n*Title:* ${item.title}\n*ASIN:* ${item.asin}\n*Price:* $${item.price}\n*Queue:* ${item.queue}\n*Country:* ${item.country}\n\n[Open on Amazon](https://www.amazon.com/dp/${item.asin})`;
        await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            chat_id: TELEGRAM_CHAT_ID,
            text: message,
            parse_mode: 'Markdown',
            disable_web_page_preview: false
        });
    } catch (err) {
        console.error('Telegram alert failed:', err.message);
    }
}

async function fireWebhook(item) {
    try {
        const payload = {
            event: 'new_item',
            item: item,
            timestamp: Date.now()
        };
        await axios.post(dashboardSettings.webhookUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 5000
        });
    } catch (err) {
        console.error('Webhook failed:', err.message);
    }
}

// ============================================================
// CONNECT TO VHELPER SOCKET — FIXED VERSION
// ============================================================
async function connectToVHelper(country, attempt = 1) {
    const maxAttempts = 3;
    
    if (countrySockets[country]) {
        try { countrySockets[country].disconnect(); } catch(e) {}
        delete countrySockets[country];
    }

    try {
        const uuidData = await getOrCreateUUID(country);
        
        const privateKeyJwk = ECDSA_PRIVATE_JWK;
        const publicKeyJwk = ECDSA_PUBLIC_JWK;

        const socketUrl = identityManager.getWsUrl();
        
        const socket = ioClient(socketUrl, {
            transports: ['websocket'],
            rejectUnauthorized: false,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 10000,
            reconnectionAttempts: Infinity,
            timeout: 20000
        });

        countrySockets[country] = socket;
        countryConnected[country] = false;

        socket.on('connect', () => {
            console.log(`[✓] Connected to VHelper for ${country.toUpperCase()}`);
            countryConnected[country] = true;
            addActivity('connection', { country, status: 'connected' });
            
            const authData = {
                api_version: 5,
                app_version: APP_VERSION,
                action: 'subscribe',
                country: country,
                uuid: uuidData.uuid,
                cid: getCID(country, uuidData.customerId || uuidData.uuid),
                device_name: DEVICE_NAME,
                s: signECDSA(privateKeyJwk, JSON.stringify({
                    api_version: 5,
                    app_version: APP_VERSION,
                    action: 'subscribe',
                    country: country,
                    uuid: uuidData.uuid,
                    cid: getCID(country, uuidData.customerId || uuidData.uuid),
                    device_name: DEVICE_NAME
                })),
                pk: publicKeyJwk
            };
            socket.emit('auth', authData);
        });

        socket.on('disconnect', (reason) => {
            console.log(`[✗] Disconnected from VHelper ${country}: ${reason}`);
            countryConnected[country] = false;
            addActivity('connection', { country, status: 'disconnected', reason });
        });

        socket.on('connect_error', (err) => {
            console.error(`[✗] Connection error for ${country}:`, err.message);
            countryConnected[country] = false;
            addActivity('connection', { country, status: 'error', error: err.message });
        });

        socket.on('message', (data) => {
            try {
                const parsed = typeof data === 'string' ? JSON.parse(data) : data;
                handleVHelperMessage(parsed, country);
            } catch (e) {
                console.error('Failed to parse VHelper message:', e.message);
            }
        });

        socket.on('item', (data) => {
            try {
                const item = extractProduct(data, country);
                broadcastItem(item);
            } catch (e) {
                console.error('Failed to process item:', e.message);
            }
        });

        socket.on('items', (data) => {
            try {
                const items = Array.isArray(data) ? data : (data.items || []);
                items.forEach(raw => {
                    const item = extractProduct(raw, country);
                    broadcastItem(item);
                });
            } catch (e) {
                console.error('Failed to process items batch:', e.message);
            }
        });

    } catch (err) {
        console.error(`Failed to connect to VHelper for ${country}:`, err.message);
        addActivity('connection', { country, status: 'error', error: err.message });
    }
}

function handleVHelperMessage(data, country) {
    if (!data) return;
    
    if (data.action === 'new_item' || data.type === 'new_item') {
        const item = extractProduct(data, country);
        broadcastItem(item);
    } else if (data.action === 'items' || data.type === 'items') {
        const items = data.items || [];
        items.forEach(raw => {
            const item = extractProduct(raw, country);
            broadcastItem(item);
        });
    } else if (data.action === 'pong' || data.type === 'pong') {
        // Heartbeat response
    } else if (data.action === 'error' || data.type === 'error') {
        console.error(`VHelper error for ${country}:`, data.error || data.message);
        addActivity('error', { country, error: data.error || data.message });
    } else {
        const item = extractProduct(data, country);
        if (item.title !== 'Unknown Product') {
            broadcastItem(item);
        }
    }
}

// ============================================================
// API ROUTES
// ============================================================
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- Identity Routes ---
app.get('/api/identity', (req, res) => {
    const current = identityManager.getCurrentIdentity();
    const history = identityManager.getHistory();
    res.json({
        current: current ? {
            uuid: current.uuid,
            country: current.country,
            createdAt: current.createdAt,
            deviceName: current.deviceName
        } : null,
        history: history.map(h => ({
            uuid: h.uuid,
            country: h.country,
            createdAt: h.createdAt,
            retiredAt: h.retiredAt
        }))
    });
});

app.post('/api/identity/rotate', async (req, res) => {
    try {
        const country = req.body.country || dashboardSettings.country || DEFAULT_COUNTRY;
        const newIdentity = await identityManager.generateNewIdentity(country);
        
        // Reconnect all sockets with new identity
        let delay = 2000;
        for (const country of SUPPORTED_COUNTRIES) {
            if (countrySockets[country]) {
                try { countrySockets[country].disconnect(); } catch(e) {}
                delete countrySockets[country];
            }
            setTimeout(() => connectToVHelper(country), delay);
            delay += 3000;
        }

        res.json({
            success: true,
            identity: {
                uuid: newIdentity.uuid,
                country: newIdentity.country,
                createdAt: newIdentity.createdAt,
                deviceName: newIdentity.deviceName
            }
        });
    } catch (error) {
        console.error('[API] Identity rotation failed:', error.message);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

app.post('/api/identity/switch', async (req, res) => {
    try {
        const { uuid } = req.body;
        if (!uuid) {
            return res.status(400).json({ success: false, error: 'Missing UUID' });
        }

        const result = await identityManager.switchToIdentity(uuid);
        if (!result) {
            return res.status(404).json({ success: false, error: 'Identity not found' });
        }

        // Reconnect all sockets
        let delay = 2000;
        for (const country of SUPPORTED_COUNTRIES) {
            if (countrySockets[country]) {
                try { countrySockets[country].disconnect(); } catch(e) {}
                delete countrySockets[country];
            }
            setTimeout(() => connectToVHelper(country), delay);
            delay += 3000;
        }

        res.json({ success: true });
    } catch (error) {
        console.error('[API] Identity switch failed:', error.message);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

app.delete('/api/identity/:uuid', (req, res) => {
    const { uuid } = req.params;
    const result = identityManager.retireIdentity(uuid);
    if (result) {
        res.json({ success: true });
    } else {
        res.status(404).json({ success: false, error: 'Identity not found' });
    }
});

// --- Items ---
app.get('/api/items', (req, res) => {
    const country = req.query.country || dashboardSettings.country || DEFAULT_COUNTRY;
    const items = allItems.filter(i => i.country === country);
    res.json(items);
});

app.get('/api/items/all', (req, res) => {
    res.json(allItems);
});

app.get('/api/items/:asin', (req, res) => {
    const item = allItems.find(i => i.asin === req.params.asin);
    if (item) res.json(item);
    else res.status(404).json({ error: 'Item not found' });
});

// --- Activity ---
app.get('/api/activity', (req, res) => {
    const limit = parseInt(req.query.limit) || 100;
    res.json(activityLog.slice(0, limit));
});

// --- Keywords ---
app.get('/api/keywords', (req, res) => {
    res.json(pinnedKeywords);
});

app.post('/api/keywords', (req, res) => {
    const { keyword } = req.body || {};
    if (!keyword || typeof keyword !== 'string') {
        return res.status(400).json({ success: false, error: 'Missing keyword' });
    }
    const cleaned = keyword.trim().toLowerCase();
    if (!cleaned) {
        return res.status(400).json({ success: false, error: 'Empty keyword' });
    }
    if (!pinnedKeywords.includes(cleaned)) {
        pinnedKeywords.push(cleaned);
        saveJSON(KEYWORDS_FILE, pinnedKeywords);
    }
    io.emit('keywordsUpdated', pinnedKeywords);
    res.json({ success: true, keywords: pinnedKeywords });
});

app.post('/api/keywords/delete', (req, res) => {
    const { keyword } = req.body || {};
    if (!keyword) {
        return res.status(400).json({ success: false, error: 'Missing keyword' });
    }
    const cleaned = String(keyword).trim().toLowerCase();
    pinnedKeywords = pinnedKeywords.filter(k => k !== cleaned);
    saveJSON(KEYWORDS_FILE, pinnedKeywords);
    io.emit('keywordsUpdated', pinnedKeywords);
    res.json({ success: true, keywords: pinnedKeywords });
});

// --- Community Keywords ---
app.get('/api/community-keywords', (req, res) => {
    res.json(communityKeywords);
});

app.post('/api/community-keywords', (req, res) => {
    const { name, keywords } = req.body || {};
    if (!name || !Array.isArray(keywords)) {
        return res.status(400).json({ success: false, error: 'Invalid data' });
    }
    communityKeywords.push({ name, keywords });
    saveJSON(COMMUNITY_KEYWORDS_FILE, communityKeywords);
    io.emit('communityKeywordsUpdated', communityKeywords);
    res.json({ success: true, data: communityKeywords });
});

app.delete('/api/community-keywords/:index', (req, res) => {
    const idx = parseInt(req.params.index);
    if (idx >= 0 && idx < communityKeywords.length) {
        communityKeywords.splice(idx, 1);
        saveJSON(COMMUNITY_KEYWORDS_FILE, communityKeywords);
        io.emit('communityKeywordsUpdated', communityKeywords);
        res.json({ success: true });
    } else {
        res.status(404).json({ success: false });
    }
});

// --- Unpinned ---
app.get('/api/unpinned', (req, res) => {
    res.json(unpinnedAsins);
});

app.post('/api/unpin', (req, res) => {
    const { asin } = req.body || {};
    if (!asin) return res.status(400).json({ success: false, error: 'Missing asin' });
    if (!unpinnedAsins.includes(asin)) {
        unpinnedAsins.push(asin);
        saveJSON(UNPINNED_FILE, unpinnedAsins);
    }
    io.emit('unpinnedUpdated', unpinnedAsins);
    res.json({ success: true, unpinned: unpinnedAsins });
});

app.post('/api/pin', (req, res) => {
    const { asin } = req.body || {};
    if (!asin) return res.status(400).json({ success: false, error: 'Missing asin' });
    unpinnedAsins = unpinnedAsins.filter(a => a !== asin);
    saveJSON(UNPINNED_FILE, unpinnedAsins);
    io.emit('unpinnedUpdated', unpinnedAsins);
    res.json({ success: true, unpinned: unpinnedAsins });
});

// --- Bookmarks ---
app.get('/api/bookmarks', (req, res) => {
    res.json(bookmarkedItems);
});

app.post('/api/bookmarks/toggle', (req, res) => {
    const { asin } = req.body || {};
    if (!asin) return res.status(400).json({ success: false, error: 'Missing asin' });
    if (bookmarkedItems.includes(asin)) {
        bookmarkedItems = bookmarkedItems.filter(a => a !== asin);
    } else {
        bookmarkedItems.push(asin);
    }
    saveJSON(BOOKMARKS_FILE, bookmarkedItems);
    io.emit('bookmarksUpdated', bookmarkedItems);
    res.json({ success: true, bookmarks: bookmarkedItems });
});

// --- Hidden ---
app.get('/api/hidden', (req, res) => {
    res.json(hiddenItems);
});

app.post('/api/hidden/toggle', (req, res) => {
    const { asin } = req.body || {};
    if (!asin) return res.status(400).json({ success: false, error: 'Missing asin' });
    if (hiddenItems.includes(asin)) {
        hiddenItems = hiddenItems.filter(a => a !== asin);
    } else {
        hiddenItems.push(asin);
    }
    saveJSON(HIDDEN_FILE, hiddenItems);
    io.emit('hiddenUpdated', hiddenItems);
    res.json({ success: true, hidden: hiddenItems });
});

// --- Delete Items ---
app.post('/api/delete-item', (req, res) => {
    const { asin } = req.body || {};
    if (!asin) return res.status(400).json({ success: false, error: 'Missing asin' });
    for (let i = allItems.length - 1; i >= 0; i--) {
        if (allItems[i].asin === asin) allItems.splice(i, 1);
    }
    io.emit('itemDeleted', { asin });
    res.json({ success: true });
});

app.post('/api/delete-items', (req, res) => {
    const { asins } = req.body || {};
    if (!Array.isArray(asins)) return res.status(400).json({ success: false, error: 'Missing asins array' });
    asins.forEach(asin => {
        for (let i = allItems.length - 1; i >= 0; i--) {
            if (allItems[i].asin === asin) allItems.splice(i, 1);
        }
        io.emit('itemDeleted', { asin });
    });
    res.json({ success: true });
});

// --- Settings ---
app.get('/api/settings', (req, res) => {
    res.json(dashboardSettings);
});

app.post('/api/settings', (req, res) => {
    const oldCountry = dashboardSettings.country;
    dashboardSettings = { ...dashboardSettings, ...(req.body || {}) };
    saveJSON(SETTINGS_FILE, dashboardSettings);
    io.emit('settingsUpdated', dashboardSettings);
    
    if (req.body.country && req.body.country !== oldCountry) {
        connectToVHelper(req.body.country);
    }
    
    res.json({ success: true, settings: dashboardSettings });
});

// --- Item Explorer ---
app.post('/api/item-explorer', async (req, res) => {
    try {
        const {
            country = dashboardSettings.country || DEFAULT_COUNTRY,
            asin = '',
            title = '',
            queue = 'all',
            page = 1,
            etvMin = '',
            etvMax = '',
            priceMin = '',
            priceMax = '',
            unavailable = 'all',
            matchHighlightKeywords = false,
            ignoreHideKeywords = false,
            orderBy = 'date_added_desc'
        } = req.body || {};

        const identity = identityManager.getCurrentIdentity();
        let uuid, privateKey;
        if (identity) {
            uuid = identity.uuid;
            privateKey = identity.privateKey;
        } else {
            const uuidData = await getOrCreateUUID(country);
            uuid = uuidData.uuid;
            privateKey = ECDSA_PRIVATE_JWK;
        }

        const cid = getCID(country, uuid);

        const payload = {
            api_version: 5,
            app_version: APP_VERSION,
            action: 'item_explorer',
            country: country,
            uuid: uuid,
            cid: cid,
            asin: asin,
            title: title,
            orderBy: orderBy,
            queue: queue,
            page: page,
            etvMin: etvMin,
            etvMax: etvMax,
            priceMin: priceMin,
            priceMax: priceMax,
            unavailable: unavailable,
            matchHighlightKeywords: matchHighlightKeywords,
            ignoreHideKeywords: ignoreHideKeywords
        };

        const dataString = JSON.stringify(payload);
        const signature = signECDSA(privateKey, dataString);
        const signedPayload = { ...payload, s: signature, pk: ECDSA_PUBLIC_JWK };

        const apiUrl = identityManager.getApiUrl();
        const response = await axios.post(apiUrl, signedPayload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 30000
        });

        if (response.data && response.data.ok === 'ok') {
            res.json({ success: true, data: response.data });
        } else {
            res.status(400).json({ success: false, error: response.data?.error || 'Item explorer failed' });
        }
    } catch (err) {
        console.error('Item Explorer error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/item-explorer/variants', async (req, res) => {
    try {
        const { asin, country = dashboardSettings.country || DEFAULT_COUNTRY } = req.body || {};
        if (!asin) return res.status(400).json({ success: false, error: 'Missing ASIN' });

        const identity = identityManager.getCurrentIdentity();
        let uuid, privateKey;
        if (identity) {
            uuid = identity.uuid;
            privateKey = identity.privateKey;
        } else {
            const uuidData = await getOrCreateUUID(country);
            uuid = uuidData.uuid;
            privateKey = ECDSA_PRIVATE_JWK;
        }

        const cid = getCID(country, uuid);

        const payload = {
            api_version: 5,
            app_version: APP_VERSION,
            action: 'item_explorer_variants',
            country: country,
            uuid: uuid,
            cid: cid,
            asin: asin
        };

        const dataString = JSON.stringify(payload);
        const signature = signECDSA(privateKey, dataString);
        const signedPayload = { ...payload, s: signature, pk: ECDSA_PUBLIC_JWK };

        const apiUrl = identityManager.getApiUrl();
        const response = await axios.post(apiUrl, signedPayload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000
        });

        if (response.data && response.data.ok === 'ok') {
            res.json({ success: true, data: response.data });
        } else {
            res.status(400).json({ success: false, error: response.data?.error || 'Variants fetch failed' });
        }
    } catch (err) {
        console.error('Variants error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/item-explorer/broadcast-log', async (req, res) => {
    try {
        const { asin, country = dashboardSettings.country || DEFAULT_COUNTRY } = req.body || {};
        if (!asin) return res.status(400).json({ success: false, error: 'Missing ASIN' });

        const identity = identityManager.getCurrentIdentity();
        let uuid, privateKey;
        if (identity) {
            uuid = identity.uuid;
            privateKey = identity.privateKey;
        } else {
            const uuidData = await getOrCreateUUID(country);
            uuid = uuidData.uuid;
            privateKey = ECDSA_PRIVATE_JWK;
        }

        const cid = getCID(country, uuid);

        const payload = {
            api_version: 5,
            app_version: APP_VERSION,
            action: 'item_explorer_broadcast_log',
            country: country,
            uuid: uuid,
            cid: cid,
            asin: asin
        };

        const dataString = JSON.stringify(payload);
        const signature = signECDSA(privateKey, dataString);
        const signedPayload = { ...payload, s: signature, pk: ECDSA_PUBLIC_JWK };

        const apiUrl = identityManager.getApiUrl();
        const response = await axios.post(apiUrl, signedPayload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000
        });

        if (response.data && response.data.ok === 'ok') {
            res.json({ success: true, data: response.data });
        } else {
            res.status(400).json({ success: false, error: response.data?.error || 'Broadcast log fetch failed' });
        }
    } catch (err) {
        console.error('Broadcast log error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// --- Stats ---
app.get('/api/stats', (req, res) => {
    const country = req.query.country || dashboardSettings.country || DEFAULT_COUNTRY;
    const items = allItems.filter(i => i.country === country);
    
    const now = Date.now();
    const hourAgo = now - 3600000;
    const dayAgo = now - 86400000;
    const weekAgo = now - 604800000;
    
    const stats = {
        total: items.length,
        lastHour: items.filter(i => new Date(i.date).getTime() > hourAgo).length,
        lastDay: items.filter(i => new Date(i.date).getTime() > dayAgo).length,
        lastWeek: items.filter(i => new Date(i.date).getTime() > weekAgo).length,
        byQueue: {},
        byPrice: { zero: 0, under50: 0, under100: 0, over100: 0 },
        byETV: { zero: 0, under50: 0, under100: 0, over100: 0 },
        topBrands: {},
        topKeywords: {},
        hourly: [],
        daily: [],
        monthly: []
    };

    const hourMap = {};
    items.forEach(item => {
        const date = new Date(item.date);
        const hourKey = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')} ${String(date.getHours()).padStart(2,'0')}:00`;
        hourMap[hourKey] = (hourMap[hourKey] || 0) + 1;
        
        stats.byQueue[item.queue] = (stats.byQueue[item.queue] || 0) + 1;
        
        const price = parseFloat(String(item.price).replace(/[^0-9.]/g, ''));
        if (!isNaN(price)) {
            if (price === 0) stats.byPrice.zero++;
            else if (price < 50) stats.byPrice.under50++;
            else if (price < 100) stats.byPrice.under100++;
            else stats.byPrice.over100++;
        }
        
        const etv = parseFloat(String(item.etv || item.price).replace(/[^0-9.]/g, ''));
        if (!isNaN(etv)) {
            if (etv === 0) stats.byETV.zero++;
            else if (etv < 50) stats.byETV.under50++;
            else if (etv < 100) stats.byETV.under100++;
            else stats.byETV.over100++;
        }
        
        if (item.brand && item.brand !== 'Unknown') {
            stats.topBrands[item.brand] = (stats.topBrands[item.brand] || 0) + 1;
        }
        
        pinnedKeywords.forEach(kw => {
            if (item.title && item.title.toLowerCase().includes(kw.toLowerCase())) {
                stats.topKeywords[kw] = (stats.topKeywords[kw] || 0) + 1;
            }
        });
    });

    const sortedHours = Object.keys(hourMap).sort();
    stats.hourly = sortedHours.map(h => ({ hour: h, count: hourMap[h] }));

    stats.topBrands = Object.entries(stats.topBrands)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .reduce((obj, [key, val]) => ({ ...obj, [key]: val }), {});

    stats.topKeywords = Object.entries(stats.topKeywords)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .reduce((obj, [key, val]) => ({ ...obj, [key]: val }), {});

    res.json(stats);
});

// --- Webhooks ---
app.post('/api/webhook', async (req, res) => {
    try {
        const { url, secret, enabled } = req.body || {};
        dashboardSettings.webhookUrl = url || dashboardSettings.webhookUrl;
        dashboardSettings.webhookSecret = secret || dashboardSettings.webhookSecret;
        dashboardSettings.enableWebhooks = enabled !== undefined ? enabled : dashboardSettings.enableWebhooks;
        saveJSON(SETTINGS_FILE, dashboardSettings);
        io.emit('settingsUpdated', dashboardSettings);
        res.json({ success: true, settings: dashboardSettings });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/webhook/test', async (req, res) => {
    try {
        const { url } = req.body || {};
        if (!url) return res.status(400).json({ success: false, error: 'Missing webhook URL' });
        const testPayload = {
            event: 'test',
            message: 'VHelper Dashboard webhook test successful!',
            timestamp: Date.now()
        };
        await axios.post(url, testPayload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 5000
        });
        res.json({ success: true, message: 'Test webhook sent successfully' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// --- Custom Sounds ---
const customSounds = {};
app.get('/api/custom-sounds', (req, res) => {
    res.json(customSounds);
});

app.post('/api/custom-sounds', (req, res) => {
    const { id, name, data, mimeType } = req.body || {};
    if (!id || !name || !data || !mimeType) {
        return res.status(400).json({ success: false, error: 'Missing required fields' });
    }
    customSounds[id] = { id, name, data, mimeType, sizeBytes: Buffer.from(data, 'base64').length };
    res.json({ success: true, sound: customSounds[id] });
});

app.delete('/api/custom-sounds/:id', (req, res) => {
    const { id } = req.params;
    if (customSounds[id]) {
        delete customSounds[id];
        res.json({ success: true });
    } else {
        res.status(404).json({ success: false, error: 'Sound not found' });
    }
});

// ============================================================
// START SERVER
// ============================================================
const PORT = process.env.PORT || 3000;

server.listen(PORT, async () => {
    console.log(`\n🍟♤ ｃ𝓐𝐓 🐟🎁`);
    console.log(`VHelper Dashboard Ultimate running on port ${PORT}`);
    console.log(`Username: ${DASHBOARD_USERNAME}`);
    console.log(`Password: ${DASHBOARD_PASSWORD}\n`);
    
    // Ensure we have an identity
    let identity = identityManager.getCurrentIdentity();
    if (!identity) {
        console.log('[Init] No identity found, generating one...');
        try {
            identity = await identityManager.generateNewIdentity(dashboardSettings.country || DEFAULT_COUNTRY);
            console.log('[Init] Generated new identity:', identity.uuid);
        } catch (e) {
            console.error('[Init] Failed to generate identity:', e.message);
        }
    }
    
    // Auto-connect to default country
    connectToVHelper(dashboardSettings.country || DEFAULT_COUNTRY);
    
    // Also connect to all supported countries - with delay to avoid rate limiting
    let delay = 2000;
    SUPPORTED_COUNTRIES.forEach(country => {
        if (country !== dashboardSettings.country) {
            setTimeout(() => connectToVHelper(country), delay);
            delay += 3000;
        }
    });
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\nShutting down...');
    Object.values(countrySockets).forEach(socket => {
        try { socket.disconnect(); } catch(e) {}
    });
    server.close(() => process.exit(0));
});
