import axios from 'axios';
import axiosRetry from 'axios-retry';

export const apiClient = axios.create({
  baseURL: '/api',
  timeout: 12000,
  headers: {
    'Content-Type': 'application/json',
  },
});

axiosRetry(apiClient, {
  retries: 3,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition: (error) => {
    const status = error.response?.status ?? 0;
    return axiosRetry.isNetworkOrIdempotentRequestError(error) || status >= 500;
  },
});

export interface ClientMeta {
  ip: string;
  device: string;
}

let cachedMeta: ClientMeta | null = null;

export async function fetchClientMeta(): Promise<ClientMeta> {
  if (cachedMeta) return cachedMeta;
  try {
    const res = await apiClient.get<ClientMeta>('/client-meta');
    cachedMeta = res.data;
    return res.data;
  } catch {
    return {
      ip: 'client-session',
      device: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 120) : 'Browser',
    };
  }
}

export async function emitRealtimeEvent(params: {
  topic: string;
  event: string;
  actorUid?: string;
  targetUids?: string[];
  broadcastMarket?: boolean;
  payload?: Record<string, unknown>;
}): Promise<ClientMeta> {
  try {
    const res = await apiClient.post<{ ip: string; device: string }>('/events/emit', {
      topic: params.topic,
      event: params.event,
      actorUid: params.actorUid,
      targetUids: params.targetUids || [],
      broadcastMarket: Boolean(params.broadcastMarket),
      payload: params.payload || {},
    });
    return { ip: res.data.ip, device: res.data.device };
  } catch {
    return fetchClientMeta();
  }
}

export async function validateShopCreateApi(payload: {
  ownerUid: string;
  existingShopCount: number;
  name: string;
  shopCategory: string;
  county: string;
  town: string;
  address: string;
  phone: string;
  email: string;
  businessHours: string;
}): Promise<void> {
  try {
    await apiClient.post('/shops/validate-create', payload);
  } catch (err: unknown) {
    if (axios.isAxiosError(err) && err.response?.data?.error) {
      throw new Error(String(err.response.data.error));
    }
    throw err;
  }
}

export async function validateProductGuardApi(
  mode: 'edit' | 'delete',
  productId: string,
  payload: {
    actorUid: string;
    productOwnerUid: string;
    shopOwnerUid: string;
    activePolepoleCount: number;
    pendingEscrowCount: number;
    pendingDeliveryCount: number;
    openDisputeCount: number;
  }
): Promise<void> {
  const endpoint = mode === 'edit' ? `/products/${productId}/validate-edit` : `/products/${productId}/validate-delete`;
  try {
    await apiClient.post(endpoint, payload);
  } catch (err: unknown) {
    if (axios.isAxiosError(err) && err.response?.data?.error) {
      throw new Error(String(err.response.data.error));
    }
    throw err;
  }
}

export async function validateProviderApplicationApi(payload: {
  businessName: string;
  providerType: string;
  contactPerson: string;
  phone: string;
  email: string;
  location: string;
  description: string;
  servicesOffered: 'CASH_IN' | 'CASH_OUT' | 'BOTH';
  cashInFeePercent: number;
  cashOutFeePercent: number;
  minAmountKsh: number;
  maxAmountKsh: number;
  paymentMethods: string[];
}): Promise<void> {
  try {
    await apiClient.post('/providers/validate-application', payload);
  } catch (err: unknown) {
    if (axios.isAxiosError(err) && err.response?.data?.error) {
      throw new Error(String(err.response.data.error));
    }
    throw err;
  }
}

export async function validateCashRequestApi(payload: {
  type: 'DEPOSIT' | 'WITHDRAWAL';
  providerStatus: string;
  servicesOffered?: 'CASH_IN' | 'CASH_OUT' | 'BOTH';
  amountKsh: number;
  minAmountKsh: number;
  maxAmountKsh: number;
  availableWalletKsh?: number;
  hasDuplicatePending?: boolean;
}): Promise<void> {
  const endpoint = payload.type === 'DEPOSIT' ? '/escrow/validate-cash-in' : '/escrow/validate-cash-out';
  try {
    await apiClient.post(endpoint, payload);
  } catch (err: unknown) {
    if (axios.isAxiosError(err) && err.response?.data?.error) {
      throw new Error(String(err.response.data.error));
    }
    throw err;
  }
}

export async function validateAdminCapFundApi(payload: {
  adminUid: string;
  recipientUid: string;
  amountKsh: number;
  reason?: string;
}): Promise<void> {
  try {
    await apiClient.post('/admin/validate-cap-fund', payload);
  } catch (err: unknown) {
    if (axios.isAxiosError(err) && err.response?.data?.error) {
      throw new Error(String(err.response.data.error));
    }
    throw err;
  }
}
