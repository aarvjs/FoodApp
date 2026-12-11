"use client";

import React, { createContext, useContext, useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { db } from "@/firebase/config";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { useAuth } from "@/providers/AuthProvider";
import { useStore } from "@/lib/store/useStore";
import { Order } from "@/types";
import { notificationAudio } from "@/utils/notificationAudio";

export interface OrderNotificationItem {
  id: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  totalAmount: number;
  branchId: string;
  branchName: string;
  paymentMethod: string;
  paymentStatus: string;
  createdAt: string;
  read: boolean;
}

interface OrderNotificationContextType {
  notifications: OrderNotificationItem[];
  unreadCount: number;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNotifications: () => void;
  requestBrowserNotificationPermission: () => void;
}

const OrderNotificationContext = createContext<OrderNotificationContextType | undefined>(undefined);

const PROCESSED_IDS_STORAGE_KEY = "food_admin_processed_order_ids_v1";
const NOTIFICATIONS_STORAGE_KEY = "food_admin_order_notifications_v1";
const ACTIVE_ALERT_IDS_STORAGE_PREFIX = "food_admin_active_alert_order_ids_v1";

const isOrderAwaitingAcceptance = (status?: string): boolean => {
  return (status || "").toString().trim().toUpperCase() === "PENDING";
};

export const OrderNotificationProvider: React.FC<{
  children: React.ReactNode;
  role: "admin" | "branchManager";
}> = ({ children, role }) => {
  const { user } = useAuth();
  const router = useRouter();
  const selectedBranchId = useStore((state) => state.selectedBranchId);
  const branches = useStore((state) => state.branches);
  const branchesRef = useRef(branches);

  useEffect(() => {
    branchesRef.current = branches;
  }, [branches]);

  const [notifications, setNotifications] = useState<OrderNotificationItem[]>([]);
  const isInitialLoadRef = useRef<boolean>(true);
  const hadUserRef = useRef<boolean>(false);
  const processedOrderIdsRef = useRef<Set<string>>(new Set());
  const activeAlertOrderIdsRef = useRef<Set<string>>(new Set());

  const activeAlertStorageKey = `${ACTIVE_ALERT_IDS_STORAGE_PREFIX}_${role}`;

  // Branch ID for Branch Manager
  const managerBranchId = user?.assignedBranchId || user?.branchId;

  // Load persisted processed order IDs, saved notifications, and active alert IDs on mount
  useEffect(() => {
    try {
      const storedProcessed = localStorage.getItem(PROCESSED_IDS_STORAGE_KEY);
      if (storedProcessed) {
        const parsed = JSON.parse(storedProcessed);
        if (Array.isArray(parsed)) {
          processedOrderIdsRef.current = new Set(parsed);
        }
      }

      const storedNotifs = localStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
      if (storedNotifs) {
        const parsed = JSON.parse(storedNotifs);
        if (Array.isArray(parsed)) {
          setNotifications(parsed);
        }
      }

      const storedActiveAlerts = localStorage.getItem(activeAlertStorageKey);
      if (storedActiveAlerts) {
        const parsed = JSON.parse(storedActiveAlerts);
        if (Array.isArray(parsed)) {
          activeAlertOrderIdsRef.current = new Set(parsed);
        }
      }
    } catch (e) {
      console.warn("Error restoring notification state from localStorage:", e);
    }

    return () => {
      notificationAudio.cleanup();
    };
  }, [activeAlertStorageKey]);

  // Save notifications to localStorage whenever state updates
  const updateNotifications = (newNotifs: OrderNotificationItem[]) => {
    setNotifications(newNotifs);
    try {
      localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(newNotifs.slice(0, 100)));
    } catch (e) {
      console.warn("Failed to persist notifications:", e);
    }
  };

  // Helper to persist processed order IDs
  const markOrderAsProcessed = (orderId: string) => {
    processedOrderIdsRef.current.add(orderId);
    try {
      const arrayToSave = Array.from(processedOrderIdsRef.current).slice(-500);
      localStorage.setItem(PROCESSED_IDS_STORAGE_KEY, JSON.stringify(arrayToSave));
    } catch (e) {
      console.warn("Failed to persist processed order IDs:", e);
    }
  };

  const userId = user?.id;

  // Real-time Firestore Listener for New Orders
  useEffect(() => {
    const saveActiveAlertIds = () => {
      try {
        const arrayToSave = Array.from(activeAlertOrderIdsRef.current);
        if (arrayToSave.length === 0) {
          localStorage.removeItem(activeAlertStorageKey);
        } else {
          localStorage.setItem(activeAlertStorageKey, JSON.stringify(arrayToSave));
        }
      } catch (e) {
        console.warn("Failed to persist active alert order IDs:", e);
      }
    };

    if (!userId) {
      if (hadUserRef.current) {
        activeAlertOrderIdsRef.current.clear();
        saveActiveAlertIds();
        hadUserRef.current = false;
      }
      notificationAudio.cleanup();
      return;
    }

    hadUserRef.current = true;

    let ordersQuery;
    if (role === "branchManager") {
      if (!managerBranchId) return;
      ordersQuery = query(
        collection(db, "orders"),
        where("branchId", "==", managerBranchId)
      );
    } else {
      // Super Admin receives orders from ALL branches
      ordersQuery = collection(db, "orders");
    }

    notificationAudio.ensureUnlockListeners();
    isInitialLoadRef.current = true;

    const unsubscribe = onSnapshot(
      ordersQuery,
      (snapshot) => {
        const currentOrdersMap = new Map<string, Order>();
        snapshot.docs.forEach((docSnap) => {
          currentOrdersMap.set(docSnap.id, {
            id: docSnap.id,
            ...docSnap.data()
          } as Order);
        });

        if (isInitialLoadRef.current) {
          // On initial load, mark all existing orders as seen/processed
          currentOrdersMap.forEach((_ord, id) => {
            processedOrderIdsRef.current.add(id);
          });
          try {
            const arrayToSave = Array.from(processedOrderIdsRef.current).slice(-500);
            localStorage.setItem(PROCESSED_IDS_STORAGE_KEY, JSON.stringify(arrayToSave));
          } catch (e) {}

          // Reconcile any persisted alert IDs against actual persisted Firestore status:
          // Never start/resume sound for orders that are already accepted, rejected, cancelled, or missing.
          for (const alertId of Array.from(activeAlertOrderIdsRef.current)) {
            const existingOrder = currentOrdersMap.get(alertId);
            const belongsToScope =
              role !== "branchManager" ||
              !managerBranchId ||
              existingOrder?.branchId === managerBranchId;
            if (!existingOrder || !belongsToScope || !isOrderAwaitingAcceptance(existingOrder.status)) {
              activeAlertOrderIdsRef.current.delete(alertId);
            }
          }
          saveActiveAlertIds();
          notificationAudio.syncActiveOrders(activeAlertOrderIdsRef.current);

          isInitialLoadRef.current = false;
          return;
        }

        // Process doc changes for newly added orders and real-time status updates
        snapshot.docChanges().forEach((change) => {
          const changedOrder = { id: change.doc.id, ...change.doc.data() } as Order;
          if (!changedOrder.id) return;

          if (change.type === "removed") {
            activeAlertOrderIdsRef.current.delete(changedOrder.id);
            return;
          }

          if (change.type === "modified") {
            if (!isOrderAwaitingAcceptance(changedOrder.status)) {
              activeAlertOrderIdsRef.current.delete(changedOrder.id);
            }
            return;
          }

          if (change.type === "added") {
            // DUPLICATE PROTECTION: Ensure order ID hasn't been processed yet
            if (processedOrderIdsRef.current.has(changedOrder.id)) {
              return;
            }

            // Role / Branch Filtering Check
            if (role === "branchManager" && managerBranchId && changedOrder.branchId !== managerBranchId) {
              return;
            }

            // Mark order as processed immediately
            markOrderAsProcessed(changedOrder.id);

            // 1. Trigger repeated alert sound only if order is awaiting acceptance
            if (isOrderAwaitingAcceptance(changedOrder.status)) {
              activeAlertOrderIdsRef.current.add(changedOrder.id);
            }

            // 2. Resolve branch name
            const foundBranch = branchesRef.current.find((b) => b.id === changedOrder.branchId);
            const branchNameStr = changedOrder.branchName || foundBranch?.name || foundBranch?.branchName || "Main Branch";

            // 3. Create Notification Item
            const notifItem: OrderNotificationItem = {
              id: `notif_${changedOrder.id}_${Date.now()}`,
              orderId: changedOrder.id,
              orderNumber: changedOrder.orderNumber || changedOrder.id.slice(0, 8),
              customerName: changedOrder.customerName || "Guest Customer",
              totalAmount: changedOrder.totalAmount || 0,
              branchId: changedOrder.branchId || "",
              branchName: branchNameStr,
              paymentMethod: changedOrder.paymentMethod || "COD",
              paymentStatus: changedOrder.paymentStatus || "PENDING",
              createdAt: changedOrder.createdAt || new Date().toISOString(),
              read: false
            };

            setNotifications((prev) => {
              const updated = [notifItem, ...prev];
              try {
                localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(updated.slice(0, 100)));
              } catch (e) {}
              return updated;
            });

            // 4. Optional Browser Notification
            if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
              try {
                new Notification("New Order Received", {
                  body: `Order #${notifItem.orderNumber} - ₹${notifItem.totalAmount} (${notifItem.branchName})`,
                  icon: "/favicon.ico"
                });
              } catch (err) {}
            }
          }
        });

        // Reconcile active ringing orders against Firestore truth so accepted/rejected/cancelled orders stop immediately
        for (const alertId of Array.from(activeAlertOrderIdsRef.current)) {
          const liveOrder = currentOrdersMap.get(alertId);
          if (!liveOrder || !isOrderAwaitingAcceptance(liveOrder.status)) {
            activeAlertOrderIdsRef.current.delete(alertId);
          }
        }
        saveActiveAlertIds();
        notificationAudio.syncActiveOrders(activeAlertOrderIdsRef.current);
      },
      (err) => {
        console.warn("Order Notification Listener Error:", err);
      }
    );

    return () => {
      unsubscribe();
      notificationAudio.cleanup();
    };
  }, [userId, role, managerBranchId, activeAlertStorageKey]);

  const markAsRead = (id: string) => {
    setNotifications((prev) => {
      const updated = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      try {
        localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(updated.slice(0, 100)));
      } catch (e) {}
      return updated;
    });
  };

  const markAllAsRead = () => {
    setNotifications((prev) => {
      const updated = prev.map((n) => ({ ...n, read: true }));
      try {
        localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(updated.slice(0, 100)));
      } catch (e) {}
      return updated;
    });
  };

  const clearNotifications = () => {
    setNotifications([]);
    try {
      localStorage.removeItem(NOTIFICATIONS_STORAGE_KEY);
    } catch (e) {}
  };

  const requestBrowserNotificationPermission = () => {
    notificationAudio.unlockAudio();
    if (typeof window !== "undefined" && "Notification" in window) {
      Notification.requestPermission();
    }
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <OrderNotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        markAsRead,
        markAllAsRead,
        clearNotifications,
        requestBrowserNotificationPermission
      }}
    >
      {children}
    </OrderNotificationContext.Provider>
  );
};

export const useOrderNotifications = () => {
  const context = useContext(OrderNotificationContext);
  if (!context) {
    throw new Error("useOrderNotifications must be used within an OrderNotificationProvider");
  }
  return context;
};
