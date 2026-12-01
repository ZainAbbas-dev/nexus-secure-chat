import { lazy, Suspense, useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { MessageSquare } from "lucide-react";
import io from "socket.io-client";
import axios from "axios";
import CryptoJS from "crypto-js";
import { getDevice } from "./security/deviceStorage";
import { authConfig, registerDevice } from "./security/deviceDirectory";
import { ENCRYPTED_PREFIX, decryptForDevice } from "./security/messageEncryption";
import { STANDARD_PREFIX } from "./security/outgoingMessage";
import { deletedForUser, isMessageAuthor } from "./messageIdentity";

// Custom Hooks
import { useEncryptedOutbox } from "./hooks/useEncryptedOutbox";
import { useWebRTC } from "./hooks/useWebRTC";
import { useWhiteboard } from "./hooks/useWhiteboard";

// UI Components
import Sidebar from "./components/Sidebar";
import ChatHeader from "./components/ChatHeader";
import MessageList from "./components/MessageList";
import MessageInput from "./components/MessageInput";

// Modals & Overlays
import ProfileModal from "./components/Modals/ProfileModal";
import TrustScoreModal from "./components/Modals/TrustScoreModal";
import CallOverlay from "./components/Modals/CallOverlay";
import Whiteboard from "./components/Whiteboard";
const LiveCodeEditor = lazy(() => import("./components/LiveCodeEditor"));

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5000";

const getRoomKey = (roomId) =>
  CryptoJS.HmacSHA256(roomId, "nexus_prime_2026_secure_layer").toString();

const generateRoomId = (me, them) => {
  const id1 = String(
    me?.email || me?.username || me?.full_name || me?.id,
  ).toLowerCase();
  const id2 = String(
    them?.email || them?.username || them?.full_name || them?.id,
  ).toLowerCase();
  return [id1, id2].sort().join("_");
};

async function decryptMessage(ciphertext, roomId, userId) {
  if (ciphertext?.startsWith(STANDARD_PREFIX)) return ciphertext.slice(STANDARD_PREFIX.length);
  if (ciphertext?.startsWith(ENCRYPTED_PREFIX)) {
    try {
      return await decryptForDevice(ciphertext, roomId, await getDevice(userId));
    } catch {
      return "[Encrypted message unavailable on this device]";
    }
  }
  if (!ciphertext || !ciphertext.startsWith("U2Fsd") || !roomId)
    return ciphertext || "";
  try {
    const bytes = CryptoJS.AES.decrypt(ciphertext, getRoomKey(roomId));
    return bytes.toString(CryptoJS.enc.Utf8) || "[Decryption Error]";
  } catch {
    return "[Decryption Error]";
  }
}
export default function ChatDashboard() {
  const navigate = useNavigate();

  const [user, setUser] = useState(() => {
    const storedUser = localStorage.getItem("nexus_user");
    return storedUser ? JSON.parse(storedUser) : null;
  });

  const [socket, setSocket] = useState(null);
  const [users, setUsers] = useState([]);
  const [activeChat, setActiveChat] = useState(null);
  const [room, setRoom] = useState("");
  const [currentMessage, setCurrentMessage] = useState("");
  const [sendError, setSendError] = useState("");
  const [keySetupError, setKeySetupError] = useState("");
  const [messages, setMessages] = useState([]);
  const persistedMessageCount = messages.filter((message) => message.id).length;
  const [isTyping, setIsTyping] = useState(false);

  const [showDeleteModal, setShowDeleteModal] = useState(null);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showClearChatModal, setShowClearChatModal] = useState(false);
  const [editName, setEditName] = useState(user?.full_name || "");
  const [showCodeEditor, setShowCodeEditor] = useState(false);
  const [codeEditorRoom, setCodeEditorRoom] = useState(null);
  const [trustData, setTrustData] = useState({
    score: 0,
    level: "New Contact",
    count: 0,
  });
  const [showTrustModal, setShowTrustModal] = useState(false);
  const [onlineUsersSet, setOnlineUsersSet] = useState(new Set());

  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const profilePicRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const activeRoomRef = useRef("");
  const sendInProgress = useRef(false);


  // Initialize Custom Hooks
  const {
    callStatus,
    callError,
    incomingCallData,
    localStream,
    remoteStream,
    startCall,
    acceptCall,
    endCallNetwork,
  } = useWebRTC(socket, user, room, API_URL);
  const {
    canvasRef,
    showWhiteboard,
    setShowWhiteboard,
    brushColor,
    setBrushColor,
    startDrawing,
    stopDrawing,
    draw,
    clearCanvas,
  } = useWhiteboard(socket, room, room ? getRoomKey(room) : null);


  useEffect(() => {
    if (!user) navigate("/");
  }, [user, navigate]);

  useEffect(() => {
    if (!user) return;
    const newSocket = io(API_URL, { auth: { token: localStorage.getItem("nexus_token") } });
    setSocket(newSocket);
    return () => newSocket.disconnect();
  }, [user]);

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    let active = true;
    let retry;
    let registering = false;
    const register = async () => {
      if (!active || registering) return;
      registering = true;
      clearTimeout(retry);
      try {
        await registerDevice(API_URL, userId);
        if (active) setKeySetupError("");
      } catch (error) {
        if (!active) return;
        if (error.response?.status === 401) {
          setKeySetupError("Your session expired. Sign out and sign in again to register this device’s encryption key.");
        } else {
          setKeySetupError("Could not register this device’s encryption key. Retrying automatically.");
          retry = setTimeout(register, 5000);
        }
      } finally {
        registering = false;
      }
    };
    void register();
    window.addEventListener("online", register);
    return () => {
      active = false;
      clearTimeout(retry);
      window.removeEventListener("online", register);
    };
  }, [userId]);

  useEffect(() => {
    if (!socket || !user?.email) return;
    const registerUser = () => socket.emit("register_user", user.email);
    registerUser();
    socket.on("connect", registerUser);

    socket.on("online_users", (emails) =>
      setOnlineUsersSet(new Set(emails.map((e) => e.toLowerCase()))),
    );
    socket.on("user_online", (email) =>
      setOnlineUsersSet((prev) => new Set(prev).add(email.toLowerCase())),
    );
    socket.on("user_offline", (email) =>
      setOnlineUsersSet((prev) => {
        const newSet = new Set(prev);
        newSet.delete(email.toLowerCase());
        return newSet;
      }),
    );

    return () => {
      socket.off("connect", registerUser);
      socket.off("online_users");
      socket.off("user_online");
      socket.off("user_offline");
    };
  }, [socket, user]);

  useEffect(() => {
    if (!user?.email) return;
    axios
      .get(`${API_URL}/api/users`)
      .then((res) => setUsers(res.data.filter((u) => u.id !== user.id)))
      .catch(() => {});
  }, [user?.email, user?.id, showProfileModal]);

  useEffect(() => {
    if (!activeChat || !socket || !user) return;
    const roomId = generateRoomId(user, activeChat);
    setRoom(roomId);
    activeRoomRef.current = roomId;
    let request;
    let active = true;
    let joined = false;
    const refreshHistory = async (force = false) => {
      if (!active || (request && !force)) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const { data } = await axios.get(
          `${API_URL}/api/messages/${encodeURIComponent(roomId)}`,
          { ...authConfig(), signal: controller.signal },
        );
        const history = await Promise.all(data.map(async (msg) => ({
          ...msg, standardDelivery: msg.message?.startsWith(STANDARD_PREFIX),
          message: await decryptMessage(msg.message, roomId, user.id),
        })));
        if (controller.signal.aborted) return;
        setMessages((previous) => {
          const historyIds = new Set(history.map((msg) => msg.id));
          const operationIds = new Set(history.map((msg) => msg.client_message_id).filter(Boolean));
          const byId = new Map(previous.filter((msg) => msg.id).map((msg) => [msg.id, msg]));
          return [
            ...history.map((msg) => {
              const live = byId.get(msg.id);
              if (!live) return msg;
              const status = live.status === "read" || (live.status === "delivered" && msg.status === "sent")
                ? live.status : msg.status;
              const is_deleted = live.is_deleted || msg.is_deleted;
              return {
                ...msg, status, is_deleted,
                message: is_deleted ? "[DELETED]" : msg.message,
                deleted_for: [...new Set([...(msg.deleted_for || []), ...(live.deleted_for || [])])],
              };
            }),
            ...previous.filter((msg) => !historyIds.has(msg.id) && !operationIds.has(msg.tempId)),
          ];
        });
      } catch {
        // Retry on reconnect or while real-time chat is unavailable.
      } finally {
        if (request === controller) request = undefined;
      }
    };
    const joinRoom = async () => {
      try {
        const membership = await socket.timeout(5000).emitWithAck("join_room", roomId);
        if (active) joined = socket.connected && membership.ok;
      } finally {
        void refreshHistory(joined);
      }
    };
    const onConnect = () => void joinRoom().catch(() => {});
    const onDisconnect = () => { joined = false; };
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    if (socket.connected) onConnect();
    else void refreshHistory();
    const retry = setInterval(() => {
      if (!joined) void refreshHistory();
    }, 5000);
    return () => {
      active = false;
      clearInterval(retry);
      request?.abort();
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      activeRoomRef.current = "";
      socket.emit("leave_room", roomId);
      setMessages([]);
      setShowWhiteboard(false);
      setShowCodeEditor(false);
      setTrustData({ score: 0, level: "New Contact", count: 0 });
    };
  }, [activeChat, user, socket, setShowWhiteboard]);

  useEffect(() => {
    if (!room) return;
    const controller = new AbortController();
    axios
      .get(`${API_URL}/api/trust/${encodeURIComponent(room)}`, {
        ...authConfig(), signal: controller.signal,
      })
      .then(({ data }) => setTrustData(data))
      .catch(() => {});
    return () => controller.abort();
  }, [room, persistedMessageCount]);

  useEffect(() => {
    if (!activeChat || !socket || !room || !user || messages.length === 0) return;
    const unread = messages.filter((msg) => !isMessageAuthor(msg, user) && msg.status !== "read" && msg.id && !msg.is_deleted);
    if (!unread.length) return;
    const unreadIds = new Set(unread.map((msg) => msg.id));
    for (const messageId of unreadIds) {
      socket.emit("message_read", { room, messageId });
    }
    setMessages((previous) => previous.map((msg) => unreadIds.has(msg.id) ? { ...msg, status: "read" } : msg));
  }, [messages, activeChat, socket, room, user]);

  useEffect(() => {
    if (!socket || !user) return;

    socket.on("receive_message", async (data) => {
      const correctRoomId = data.room_id || data.room;
      if (correctRoomId !== room) return;
      const message = await decryptMessage(data.message, correctRoomId, user.id);
      if (activeRoomRef.current !== correctRoomId) return;
      setMessages((previous) => {
        if (previous.some((entry) => entry.id === data.id)) return previous;
        return [...previous, { ...data, message, standardDelivery: data.message?.startsWith(STANDARD_PREFIX) }].sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity));
      });
      if (!isMessageAuthor(data, user) && data.id) {
        socket.emit("message_delivered", { room: correctRoomId, messageId: data.id });
      }
    });

    socket.on("message_delivered", ({ id, tempId }) =>
      setMessages((prev) =>
        prev.map((msg) =>
          (msg.id === id || (tempId && msg.tempId === tempId)) && msg.status !== "read"
            ? { ...msg, status: "delivered" }
            : msg,
        ),
      ),
    );
    socket.on("message_read", ({ id, tempId }) =>
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === id || (tempId && msg.tempId === tempId)
            ? { ...msg, status: "read" }
            : msg,
        ),
      ),
    );
    socket.on("message_deleted_everyone", (id) =>
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === id || msg.tempId === id
            ? { ...msg, is_deleted: true, message: "[DELETED]" }
            : msg,
        ),
      ),
    );
    socket.on("user_typing", () => setIsTyping(true));
    socket.on("user_stopped_typing", () => setIsTyping(false));

    return () => {
      socket.off("receive_message");
      socket.off("message_delivered");
      socket.off("message_read");
      socket.off("message_deleted_everyone");
      socket.off("user_typing");
      socket.off("user_stopped_typing");
    };
  }, [room, user, socket]);

  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    };
  }, []);

  const handleTyping = (e) => {
    setCurrentMessage(e.target.value);
    if (!room || !socket) return;
    socket.emit("typing", room);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(
      () => socket.emit("stop_typing", room),
      1500,
    );
  };

  const { queueMessage, pending } = useEncryptedOutbox({
    api: API_URL, socket, userId,
    onDelivered: (saved, text) => {
      if (activeRoomRef.current !== saved.room_id) return;
      setMessages(previous => previous.some(message => message.id === saved.id)
        ? previous
        : [...previous, { ...saved, message: saved.is_deleted ? "[DELETED]" : text }]
          .sort((first, second) => first.id - second.id));
    },
  });
  const sentOperations = new Set(messages.map(message => message.client_message_id));
  const pendingInRoom = pending.filter(message => message.author_id === userId && message.room_id === room &&
    !sentOperations.has(message.client_message_id));
  const pendingCount = pendingInRoom.length;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isTyping, pendingCount]);

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!currentMessage.trim() || !room || !socket || sendInProgress.current) return;
    sendInProgress.current = true;
    try {
      setSendError("");
      await queueMessage({ text: currentMessage, room, contactId: activeChat.id });
      setCurrentMessage(draft => draft === currentMessage ? "" : draft);
      socket.emit("stop_typing", room);
    } catch {
      if (activeRoomRef.current === room) setSendError("Could not securely save this message. Your draft is still here.");
    } finally {
      sendInProgress.current = false;
    }
  };
  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file || !room) return;
    const formData = new FormData();
    formData.append("file", file);
    try {
      const res = await axios.post(`${API_URL}/api/upload`, formData, authConfig());
      await queueMessage({ text: res.data.url, room, contactId: activeChat.id });
    } catch (err) {
      if (activeRoomRef.current === room) setSendError(err.response?.data?.error || "File upload failed.");
    }
  };
  const handleLogout = () => {
    localStorage.clear();
    if (socket) socket.disconnect();
    navigate("/");
  };
  const handleDeleteMessage = async (type) => {
    if (!showDeleteModal?.id || !socket) return;
    const messageId = showDeleteModal.id;
    setShowDeleteModal(null);
    try {
      const result = await socket.timeout(5000).emitWithAck("delete_message", {
        messageId, type, room,
      });
      if (!result?.ok) throw new Error("Deletion rejected");
      if (activeRoomRef.current !== room) return;
      setMessages((previous) => previous.map((message) => {
        if (message.id !== messageId) return message;
        return type === "me"
          ? { ...message, deleted_for: [...(message.deleted_for || []), deletedForUser(user)] }
          : { ...message, is_deleted: true, message: "[DELETED]" };
      }));
    } catch {
      if (activeRoomRef.current === room) setSendError("Could not delete this message.");
    }
  };

  const handleClearChat = async () => {
    setShowClearChatModal(false);
    try {
      const result = await socket.timeout(5000).emitWithAck("clear_chat", { room });
      if (!result?.ok) throw new Error("Chat clear rejected");
      if (activeRoomRef.current === room) setMessages([]);
    } catch {
      if (activeRoomRef.current === room) setSendError("Could not clear this chat.");
    }
  };
  const handleProfileUpdate = async (e, profileFields = {}) => {
    e.preventDefault();
    try {
      const res = await axios.put(`${API_URL}/api/users/profile`, {
        full_name: editName,
        avatar: user.avatar || "",
        about: profileFields.about ?? user.about ?? "",
        status: profileFields.status ?? user.status ?? "Online",
      }, authConfig());
      const updatedUser = { ...user, ...res.data };
      localStorage.setItem("nexus_user", JSON.stringify(updatedUser));
      setUser(updatedUser);
      setShowProfileModal(false);
    } catch (err) {
      console.error("Profile update failed", err);
    }
  };
  const handleAvatarUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return;
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const res = await axios.put(`${API_URL}/api/users/profile`, {
        full_name: user.full_name,
        avatar: dataUrl,
        about: user.about || "",
        status: user.status || "Online",
      }, authConfig());
      const updatedUser = { ...user, ...res.data };
      localStorage.setItem("nexus_user", JSON.stringify(updatedUser));
      setUser(updatedUser);
    } catch (err) {
      console.error("Avatar upload failed", err);
    }
    e.target.value = "";
  };
  const handleRemoveAvatar = async () => {
    try {
      const res = await axios.put(`${API_URL}/api/users/profile`, {
        full_name: user.full_name,
        avatar: "",
        about: user.about || "",
        status: user.status || "Online",
      }, authConfig());
      const updatedUser = { ...user, ...res.data };
      localStorage.setItem("nexus_user", JSON.stringify(updatedUser));
      setUser(updatedUser);
    } catch (err) {
      console.error("Avatar removal failed", err);
    }
  };

  const handleCodeEditorVisibility = (open) => {
    if (open) setCodeEditorRoom(room);
    setShowCodeEditor(open);
  };

  if (!user) return null;

  const shieldColor =
    trustData.score >= 75
      ? "text-green-400"
      : trustData.score >= 40
        ? "text-yellow-400"
        : "text-gray-400";
  const shieldBg =
    trustData.score >= 75
      ? "bg-green-500/10 border-green-500/20"
      : trustData.score >= 40
        ? "bg-yellow-500/10 border-yellow-500/20"
        : "bg-gray-500/10 border-gray-500/20";

  return (
    <div className="flex h-screen bg-dark-900 text-white overflow-hidden relative">
      <Sidebar
        user={user}
        users={users}
        activeChat={activeChat}
        setActiveChat={setActiveChat}
        callStatus={callStatus}
        onlineUsersSet={onlineUsersSet}
        setShowProfileModal={setShowProfileModal}
        handleLogout={handleLogout}
      />

      <div
        className={`flex-1 flex flex-col bg-dark-900/95 transition-all z-10 ${!activeChat ? "max-sm:hidden" : ""}`}
      >
        {keySetupError && <p role="alert" className="px-4 py-2 text-sm text-red-300">{keySetupError}</p>}
        {activeChat ? (
          <>
            <ChatHeader
              activeChat={activeChat}
              trustData={trustData}
              shieldBg={shieldBg}
              shieldColor={shieldColor}
              callStatus={callStatus}
              setShowTrustModal={setShowTrustModal}
              startCall={startCall}
              setShowWhiteboard={setShowWhiteboard}
              setShowCodeEditor={handleCodeEditorVisibility}
              setShowClearChatModal={setShowClearChatModal}
            />
            <MessageList
              messages={[...messages, ...pendingInRoom]}
              user={user}
              isTyping={isTyping}
              messagesEndRef={messagesEndRef}
              API_URL={API_URL}
              setShowDeleteModal={setShowDeleteModal}
              setShowCodeEditor={handleCodeEditorVisibility}
            />
            {(sendError || callError) && <p role="alert" className="px-4 text-sm text-red-300">{sendError || callError}</p>}
            <MessageInput
              currentMessage={currentMessage}
              handleTyping={handleTyping}
              sendMessage={sendMessage}
              fileInputRef={fileInputRef}
              handleFileUpload={handleFileUpload}
              insertCodeTemplate={() => {
                setCurrentMessage("LIVE_CODE_BLOCK");
                handleCodeEditorVisibility(true);
              }}
              activeChat={activeChat}
            />
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-gray-500">
            <MessageSquare className="h-16 w-16 mb-4 opacity-20" />
            <h2 className="text-xl font-semibold">Nexus Secure</h2>
          </div>
        )}
      </div>

      {showTrustModal && (
        <TrustScoreModal
          setShowTrustModal={setShowTrustModal}
          trustData={trustData}
          shieldColor={shieldColor}
          activeChat={activeChat}
        />
      )}
      {socket && room && (showCodeEditor || codeEditorRoom === room) && (
        <Suspense fallback={<div role="status">Loading code editor…</div>}>
          <LiveCodeEditor
            key={room}
            socket={socket}
            room={room}
            isOpen={showCodeEditor}
            setShowCodeEditor={handleCodeEditorVisibility}
          />
        </Suspense>
      )}
      {showWhiteboard && (
        <Whiteboard
          setShowWhiteboard={setShowWhiteboard}
          brushColor={brushColor}
          setBrushColor={setBrushColor}
          clearCanvas={clearCanvas}
          canvasRef={canvasRef}
          startDrawing={startDrawing}
          draw={draw}
          stopDrawing={stopDrawing}
        />
      )}
      {showClearChatModal && (
        <div className="absolute inset-0 bg-dark-900/80 z-50 flex items-center justify-center backdrop-blur-sm">
          <div className="bg-dark-800 p-6 rounded-3xl border border-gray-700 text-center flex flex-col items-center w-80 shadow-2xl">
            <h3 className="text-lg font-bold text-white mb-2">
              Clear this chat?
            </h3>
            <p className="text-sm text-gray-400 mb-6">
              Messages will only be removed from your device.
            </p>
            <div className="flex flex-col gap-3 w-full">
              <button
                onClick={handleClearChat}
                className="w-full bg-red-500 hover:bg-red-600 text-white py-3 rounded-xl font-medium transition"
              >
                Clear chat
              </button>
              <button
                onClick={() => setShowClearChatModal(false)}
                className="w-full bg-dark-700 hover:bg-dark-600 text-white py-3 rounded-xl font-medium transition"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {showProfileModal && (
        <ProfileModal
          user={user}
          editName={editName}
          setEditName={setEditName}
          setShowProfileModal={setShowProfileModal}
          profilePicRef={profilePicRef}
          handleAvatarUpload={handleAvatarUpload}
          handleRemoveAvatar={handleRemoveAvatar}
          handleProfileUpdate={handleProfileUpdate}
        />
      )}
      {showDeleteModal && (
        <div className="absolute inset-0 bg-dark-900/70 z-50 flex items-center justify-center backdrop-blur-sm">
          <div className="bg-dark-800 p-6 rounded-3xl border border-gray-700 text-center flex flex-col items-center w-80 shadow-2xl">
            <h3 className="text-lg font-bold text-white mb-6">
              Delete Message?
            </h3>
            <div className="flex flex-col gap-3 w-full">
              {showDeleteModal.author_id != null && isMessageAuthor(showDeleteModal, user) && (
                <button
                  onClick={() => handleDeleteMessage("everyone")}
                  className="w-full bg-transparent border border-red-500 text-red-500 hover:bg-red-500 hover:text-white py-3 rounded-xl font-medium transition"
                >
                  Delete for everyone
                </button>
              )}
              <button
                onClick={() => handleDeleteMessage("me")}
                className="w-full bg-dark-700 hover:bg-dark-600 text-white py-3 rounded-xl font-medium transition"
              >
                Delete for me
              </button>
              <button
                onClick={() => setShowDeleteModal(null)}
                className="w-full bg-transparent text-gray-400 hover:text-white py-2 mt-2 transition"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      <CallOverlay
        callStatus={callStatus}
        incomingCallData={incomingCallData}
        acceptCall={acceptCall}
        localStream={localStream}
        remoteStream={remoteStream}
        endCallNetwork={endCallNetwork}
      />
    </div>
  );
}
