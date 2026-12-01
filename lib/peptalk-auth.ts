import { createHash, timingSafeEqual } from 'node:crypto';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

let db: Firestore | null = null;

function getPepTalkFirestore(): Firestore | null {
    if (db) return db;
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').replace(/^"|"$/g, '');
    if (!projectId || !clientEmail || !privateKey) return null;

    const app: App =
        getApps()[0] ||
        initializeApp({
            credential: cert({ projectId, clientEmail, privateKey })
        });
    db = getFirestore(app);
    return db;
}

function safeEqual(a: string, b: string) {
    const ha = createHash('sha256').update(a).digest();
    const hb = createHash('sha256').update(b).digest();
    return timingSafeEqual(ha, hb);
}

export interface PepTalkStaffMember {
    email: string;
    name: string;
    role: string;
    status: string;
    currentPassword: string;
    lastNotifiedAt: string | null;
}

export async function getPepTalkRoster(): Promise<{ connected: boolean; staff: PepTalkStaffMember[]; weekLabel?: string }> {
    const firestore = getPepTalkFirestore();
    if (!firestore) return { connected: false, staff: [] };
    try {
        const snap = await firestore.collection('peptalk').doc('roster').get();
        if (!snap.exists) return { connected: true, staff: [] };
        const data = snap.data() as {
            staff?: Array<{ email?: string; name?: string; role?: string; status?: string; currentPassword?: string; lastNotifiedAt?: string }>;
            weeklyAccess?: { currentPassword?: string; weekLabel?: string };
        };
        const fallbackPass = String(data?.weeklyAccess?.currentPassword || '');
        const staff: PepTalkStaffMember[] = (Array.isArray(data?.staff) ? data.staff : []).map(m => ({
            email: String(m.email || '').trim().toLowerCase(),
            name: String(m.name || ''),
            role: String(m.role || 'Clinician'),
            status: String(m.status || 'active'),
            currentPassword: String(m.currentPassword || fallbackPass),
            lastNotifiedAt: m.lastNotifiedAt ? String(m.lastNotifiedAt) : null
        })).filter(m => m.email);
        return { connected: true, staff, weekLabel: data?.weeklyAccess?.weekLabel };
    } catch {
        return { connected: false, staff: [] };
    }
}

export type PepTalkAuthResult =
    | { configured: false }
    | { configured: true; ok: true; name: string; role: string }
    | { configured: true; ok: false; suspended?: boolean; error?: string };

/**
 * Verifies a @cliniclivingplus.com login against PepTalk's Firestore roster (peptalk/roster).
 * Single source of truth: per-doctor weekly passwords & active/suspended status sync instantly.
 */
export async function verifyPepTalkStaffLogin(email: string, password: string): Promise<PepTalkAuthResult> {
    const firestore = getPepTalkFirestore();
    if (!firestore) return { configured: false };

    try {
        const snap = await firestore.collection('peptalk').doc('roster').get();
        if (!snap.exists) return { configured: true, ok: false };

        const data = snap.data() as {
            staff?: Array<{ email?: string; name?: string; role?: string; status?: string; currentPassword?: string }>;
            weeklyAccess?: { currentPassword?: string };
        };

        const target = email.trim().toLowerCase();
        const staff = Array.isArray(data?.staff) ? data.staff : [];
        const member = staff.find(m => String(m.email || '').trim().toLowerCase() === target);

        if (!member) {
            return { configured: true, ok: false };
        }

        if (member.status === 'suspended') {
            return {
                configured: true,
                ok: false,
                suspended: true,
                error: 'Your clinic account is currently suspended. Contact your administrator.'
            };
        }

        const expectedPassword = String(member.currentPassword || data?.weeklyAccess?.currentPassword || '').trim();
        if (!expectedPassword || !safeEqual(password.trim(), expectedPassword)) {
            return { configured: true, ok: false };
        }

        return {
            configured: true,
            ok: true,
            name: String(member.name || target.split('@')[0]),
            role: String(member.role || 'Clinician')
        };
    } catch (err) {
        console.warn('LP PepTalk roster lookup failed:', err instanceof Error ? err.message : 'error');
        return { configured: false };
    }
}
