const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

// Deduplicate concurrent identical GET requests in-flight
const inFlightGetRequests = new Map<string, Promise<any>>();

export class ApiError extends Error {
  status: number;
  data?: any;

  constructor(message: string, status: number, data?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export interface AiChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export class ApiClient {
  static wakeUpBackend() {
    if (typeof window === 'undefined') return;
    try {
      fetch(`${API_BASE}/api/docs`, { method: 'GET', mode: 'no-cors' }).catch(() => {});
    } catch {
      // Ignore background wake errors
    }
  }

  private static getToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('fit_token');
  }

  private static async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const method = (options.method || 'GET').toUpperCase();
    const token = this.getToken();
    const dedupeKey = method === 'GET' ? `${token || 'anon'}:${endpoint}` : null;

    if (dedupeKey && inFlightGetRequests.has(dedupeKey)) {
      return inFlightGetRequests.get(dedupeKey) as Promise<T>;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const executeFetch = (async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 65000);

      try {
        const res = await fetch(`${API_BASE}${endpoint}`, {
          ...options,
          headers,
          signal: options.signal || controller.signal,
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const errorMsg = data.message || `Lỗi yêu cầu (${res.status})`;
          const formattedMsg = Array.isArray(errorMsg) ? errorMsg.join(', ') : errorMsg;
          throw new ApiError(formattedMsg, res.status, data);
        }

        return data as T;
      } catch (err: any) {
        if (err.name === 'AbortError') {
          throw new ApiError('Kết nối máy chủ quá thời gian chờ (Server timeout). Vui lòng thử lại sau giây lát.', 408);
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
      }
    })();

    if (dedupeKey) {
      inFlightGetRequests.set(dedupeKey, executeFetch);
      executeFetch
        .finally(() => {
          inFlightGetRequests.delete(dedupeKey);
        })
        .catch(() => {});
    }

    return executeFetch;
  }

  // Auth
  static async register(body: any) {
    return this.request<any>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async login(body: any) {
    return this.request<any>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async googleAuth(credential: string) {
    return this.request<any>('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    });
  }

  // User & Profile
  static async getProfile() {
    return this.request<any>('/users/me');
  }

  static async submitOnboarding(body: any) {
    return this.request<any>('/users/onboarding', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async updateProfile(body: {
    name?: string;
    avatar?: string;
    height?: number;
    weight?: number;
    primaryGoal?: string;
    injuries?: string[];
    availableEquipment?: string[];
  }) {
    return this.request<any>('/users/profile', {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  // AI Recommendation & Hybrid LLM Coach
  static async getDailyRecommendation() {
    return this.request<any>('/recommendations/daily');
  }

  static async getAuxiliaryRecommendation() {
    return this.request<any>('/recommendations/auxiliary');
  }

  static async configureGeminiKey(apiKey?: string) {
    return this.request<{
      valid: boolean;
      engine: 'GEMINI_2_5_FLASH' | 'HYBRID_EXPERT_ENGINE';
      model: string | null;
      message: string;
    }>('/recommendations/config-key', {
      method: 'POST',
      body: JSON.stringify({ apiKey }),
    });
  }

  static async sendAiChatMessage(body: {
    message: string;
    history?: AiChatHistoryItem[];
    language?: 'vi' | 'en';
    clientApiKey?: string;
  }) {
    return this.request<{
      reply: string;
      engine: 'GEMINI_2_5_FLASH' | 'HYBRID_EXPERT_ENGINE';
      model?: string;
    }>('/recommendations/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  // Workouts
  static async submitWorkout(body: any) {
    return this.request<any>('/workouts/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async submitCheckin(body: any) {
    return this.request<any>('/workouts/checkin', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async getWorkoutHistory() {
    return this.request<any[]>('/workouts/history');
  }

  static async getTodayStatus() {
    return this.request<any>('/workouts/today-status');
  }

  // Gamification & Shop
  static async getShopItems() {
    return this.request<any[]>('/gamification/shop');
  }

  static async buyShopItem(itemId: string) {
    return this.request<any>(`/gamification/shop/buy/${itemId}`, {
      method: 'POST',
    });
  }

  static async getInventory() {
    return this.request<any[]>('/gamification/inventory');
  }

  // Buddy
  static async getMyBuddy() {
    return this.request<any>('/buddy/my-buddy');
  }

  static async findBuddyMatches() {
    return this.request<any[]>('/buddy/matchmaking');
  }

  static async connectBuddy(targetUserId: string) {
    return this.request<any>(`/buddy/connect/${targetUserId}`, {
      method: 'POST',
    });
  }

  static async giftStreakFreeze(targetUserId: string, note?: string) {
    return this.request<any>(`/buddy/gift-freeze/${targetUserId}`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
  }

  static async unpairBuddy() {
    return this.request<any>('/buddy/unpair', {
      method: 'POST',
    });
  }

  static async nudgeBuddy() {
    return this.request<any>('/buddy/nudge', {
      method: 'POST',
    });
  }

  // Notifications & Firebase Cloud Messaging (FCM)
  static async getNotifications() {
    return this.request<{ notifications: any[]; unreadCount: number }>('/notifications');
  }

  static async registerFcmToken(body: {
    fcmToken?: string;
    reminderTime?: string;
    reminderEnabled?: boolean;
  }) {
    return this.request<any>('/notifications/fcm-token', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  static async sendTestPush(language: 'vi' | 'en' = 'vi') {
    return this.request<any>('/notifications/test-push', {
      method: 'POST',
      body: JSON.stringify({ language }),
    });
  }

  static async markNotificationRead(id: string) {
    return this.request<any>(`/notifications/${id}/read`, {
      method: 'PATCH',
    });
  }

  static async markAllNotificationsRead() {
    return this.request<any>('/notifications/read-all', {
      method: 'PATCH',
    });
  }

  static async deleteNotification(id: string) {
    return this.request<any>(`/notifications/${id}`, {
      method: 'DELETE',
    });
  }

  static async clearAllNotifications() {
    return this.request<any>('/notifications', {
      method: 'DELETE',
    });
  }

  // Direct Messages (User-to-User Chat)
  static async getMessageContacts() {
    return this.request<{ contacts: any[]; totalUnread: number }>('/messages/contacts');
  }

  static async getConversation(
    partnerId: string,
    params?: { limit?: number; before?: string; after?: string },
  ) {
    const query = new URLSearchParams();
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.before) query.set('before', params.before);
    if (params?.after) query.set('after', params.after);
    const qs = query.toString();
    return this.request<{
      partner: any;
      messages: any[];
      hasMore?: boolean;
      readUpTo?: string | null;
    }>(`/messages/conversation/${partnerId}${qs ? `?${qs}` : ''}`);
  }

  static async sendDirectMessage(partnerId: string, content: string) {
    return this.request<any>(`/messages/send/${partnerId}`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    });
  }
}
