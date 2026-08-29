/* db.js — IndexedDB data layer for Phone CRM.
   No backend, no network calls. Every record lives in the browser's
   IndexedDB store on this device only. */

const DB_NAME = 'phonecrm-db';
const DB_VERSION = 1;
const STORE_PROFILES = 'profiles';
const STORE_CUSTOMERS = 'customers';

let _dbPromise = null;

function uid(prefix) {
  const rnd = (crypto.randomUUID && crypto.randomUUID()) ||
    `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return prefix ? `${prefix}_${rnd}` : rnd;
}

function openDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains(STORE_PROFILES)) {
        const profiles = db.createObjectStore(STORE_PROFILES, { keyPath: 'id' });
        profiles.createIndex('createdAt', 'createdAt');
      }

      if (!db.objectStoreNames.contains(STORE_CUSTOMERS)) {
        const customers = db.createObjectStore(STORE_CUSTOMERS, { keyPath: 'id' });
        customers.createIndex('profileId', 'profileId');
        customers.createIndex('leadStatus', 'leadStatus');
        customers.createIndex('orderStatus', 'orderStatus');
        customers.createIndex('reminderDate', 'reminderDate');
        customers.createIndex('followUpDate', 'followUpDate');
        customers.createIndex('updatedAt', 'updatedAt');
      }
    };

    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror = (e) => reject(e.target.error);
  });
  return _dbPromise;
}

function tx(storeName, mode) {
  return openDb().then((db) => db.transaction(storeName, mode).objectStore(storeName));
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const DB = {
  uid,

  /* ---------- Profiles ---------- */
  async addProfile(profile) {
    const store = await tx(STORE_PROFILES, 'readwrite');
    const record = {
      id: uid('profile'),
      name: profile.name || 'New Profile',
      color: profile.color || '#d98a3d',
      avatar: (profile.name || 'P').trim().charAt(0).toUpperCase(),
      createdAt: Date.now(),
    };
    await reqToPromise(store.add(record));
    return record;
  },

  async getProfiles() {
    const store = await tx(STORE_PROFILES, 'readonly');
    const all = await reqToPromise(store.getAll());
    return all.sort((a, b) => a.createdAt - b.createdAt);
  },

  async updateProfile(profile) {
    const store = await tx(STORE_PROFILES, 'readwrite');
    await reqToPromise(store.put(profile));
    return profile;
  },

  async deleteProfile(id) {
    const store = await tx(STORE_PROFILES, 'readwrite');
    await reqToPromise(store.delete(id));
    // cascade delete that profile's customers
    const custStore = await tx(STORE_CUSTOMERS, 'readwrite');
    const idx = custStore.index('profileId');
    const range = IDBKeyRange.only(id);
    await new Promise((resolve, reject) => {
      const cursorReq = idx.openCursor(range);
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) { cursor.delete(); cursor.continue(); } else resolve();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    });
  },

  /* ---------- Customers ---------- */
  async addCustomer(data) {
    const store = await tx(STORE_CUSTOMERS, 'readwrite');
    const now = Date.now();
    const record = Object.assign({
      id: uid('cust'),
      profileId: data.profileId,
      name: '',
      phone: '',
      email: '',
      company: '',
      leadStatus: 'cold',
      orderStatus: 'new',
      amount: 0,
      notes: '',
      followUpDate: null,
      tags: [],
      callHistory: [],
      reminderDate: null,
      reminderDone: false,
      createdAt: now,
      updatedAt: now,
    }, data);
    await reqToPromise(store.add(record));
    return record;
  },

  async getCustomer(id) {
    const store = await tx(STORE_CUSTOMERS, 'readonly');
    return reqToPromise(store.get(id));
  },

  async getCustomersByProfile(profileId) {
    const store = await tx(STORE_CUSTOMERS, 'readonly');
    const idx = store.index('profileId');
    const all = await reqToPromise(idx.getAll(IDBKeyRange.only(profileId)));
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async updateCustomer(record) {
    record.updatedAt = Date.now();
    const store = await tx(STORE_CUSTOMERS, 'readwrite');
    await reqToPromise(store.put(record));
    return record;
  },

  async deleteCustomer(id) {
    const store = await tx(STORE_CUSTOMERS, 'readwrite');
    await reqToPromise(store.delete(id));
  },

  /* ---------- Backup / restore ---------- */
  async exportAll() {
    const profiles = await this.getProfiles();
    const custStore = await tx(STORE_CUSTOMERS, 'readonly');
    const customers = await reqToPromise(custStore.getAll());
    return {
      app: 'phone-crm',
      version: DB_VERSION,
      exportedAt: new Date().toISOString(),
      profiles,
      customers,
    };
  },

  async importAll(payload, mode = 'merge') {
    if (!payload || !Array.isArray(payload.profiles) || !Array.isArray(payload.customers)) {
      throw new Error('That file does not look like a Phone CRM backup.');
    }
    const profileStore = await tx(STORE_PROFILES, 'readwrite');
    const custStore = await tx(STORE_CUSTOMERS, 'readwrite');

    if (mode === 'replace') {
      await reqToPromise(profileStore.clear());
      await reqToPromise(custStore.clear());
    }
    for (const p of payload.profiles) {
      await reqToPromise(profileStore.put(p));
    }
    for (const c of payload.customers) {
      await reqToPromise(custStore.put(c));
    }
    return true;
  },

  async wipeEverything() {
    const profileStore = await tx(STORE_PROFILES, 'readwrite');
    const custStore = await tx(STORE_CUSTOMERS, 'readwrite');
    await reqToPromise(profileStore.clear());
    await reqToPromise(custStore.clear());
  },
};

// Expose globally — no module bundler, kept plain for GitHub Pages / file:// use.
window.DB = DB;
