import { create } from 'zustand';

export type ActiveRoute =
  | 'market'
  | 'orders'
  | 'escrow'
  | 'wallet'
  | 'explorer'
  | 'seller'
  | 'treasury'
  | 'profile';

interface MalipoStoreState {
  route: ActiveRoute;
  selectedShopId: string | null;
  socketConnected: boolean;
  lastSyncAt: string | null;
  lastEventLabel: string | null;
  setRoute: (route: ActiveRoute) => void;
  setSelectedShopId: (shopId: string | null) => void;
  setSocketConnected: (connected: boolean) => void;
  recordSyncEvent: (label: string) => void;
}

export const useMalipoStore = create<MalipoStoreState>((set) => ({
  route: 'market',
  selectedShopId: null,
  socketConnected: false,
  lastSyncAt: null,
  lastEventLabel: null,
  setRoute: (route) => set({ route }),
  setSelectedShopId: (selectedShopId) => set({ selectedShopId }),
  setSocketConnected: (socketConnected) => set({ socketConnected }),
  recordSyncEvent: (lastEventLabel) =>
    set({ lastEventLabel, lastSyncAt: new Date().toISOString() }),
}));
