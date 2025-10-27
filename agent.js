import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  updateDoc,
  addDoc,
  serverTimestamp,
  onSnapshot,
  query,
  orderBy,
  limit,
  getDocs,
  deleteDoc,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
  deleteObject,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";

const conversationListEl = document.getElementById("conversation-list");
const timelineEl = document.getElementById("chat-timeline");
const chatCustomerNameEl = document.getElementById("chat-customer-name");
const emailEl = document.getElementById("customer-email");
const memberIdEl = document.getElementById("customer-member-id");
const tierEl = document.getElementById("customer-tier");
const ltvEl = document.getElementById("customer-ltv");
const languageEl = document.getElementById("customer-language");
const activityListEl = document.getElementById("activity-list");
const assignButton = document.getElementById("assign-button");
const resolveButton = document.getElementById("resolve-button");
const deleteButton = document.getElementById("delete-button");
const messageInput = document.getElementById("message-input");
const chatForm = document.getElementById("chat-form");
const sendButton = chatForm.querySelector(".send-button");
const cannedResponseSelect = document.getElementById("canned-response");
const fileInput = document.getElementById("agent-file-input");
const attachmentPreview = document.getElementById("agent-attachment-preview");
const saveNoteButton = document.getElementById("save-note");
const notesTextarea = document.getElementById("agent-notes");
const scheduleFollowupButton = document.getElementById("schedule-followup");
const followupModal = document.getElementById("followup-modal");
const cancelFollowupButton = document.getElementById("cancel-followup");
const closeModalButton = document.getElementById("close-modal");
const followupForm = document.getElementById("followup-form");
const searchInput = document.querySelector(".sidebar__search input");
const filterChips = Array.from(document.querySelectorAll(".chip"));

const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
const notificationAudio = new Audio("notification/notification.mp3");
notificationAudio.preload = "auto";
let notificationPrimed = false;

const state = {
  chats: new Map(),
  filter: "all",
  search: "",
  selectedId: null,
  pendingAttachments: [],
};

let db = null;
let storage = null;
let unsubscribeChats = null;
let unsubscribeMessages = null;
let unsubscribeActivity = null;
let messagesReady = false;

init();

function init() {
  if (!window.FIREBASE_CONFIG) {
    alert("Support console unavailable: Firebase configuration missing.");
    throw new Error("Missing Firebase configuration");
  }

  const app = initializeApp(window.FIREBASE_CONFIG);
  db = getFirestore(app);
  storage = getStorage(app);

  subscribeToChats();
  setupUIHandlers();
  renderConversationList();
  renderTimeline();
  renderDetails();
}

function subscribeToChats() {
  if (unsubscribeChats) {
    unsubscribeChats();
  }

  const chatsQuery = query(collection(db, "chats"), orderBy("updatedAt", "desc"));
  unsubscribeChats = onSnapshot(
    chatsQuery,
    (snapshot) => {
      const nextMap = new Map();
      snapshot.forEach((docSnap) => {
        const chat = normalizeChatDoc(docSnap);
        const existing = state.chats.get(chat.id);
        if (existing) {
          chat.messages = existing.messages;
          chat.activity = existing.activity;
          chat.messagesLoaded = existing.messagesLoaded;
          chat.activityLoaded = existing.activityLoaded;
        }
        nextMap.set(chat.id, chat);
      });

      state.chats = nextMap;
      const firstId = snapshot.docs.length ? snapshot.docs[0].id : null;
      if (!state.selectedId || !state.chats.has(state.selectedId)) {
        state.selectedId = firstId;
        subscribeToSelectedChat(state.selectedId);
      }

      renderConversationList();
      renderDetails();
      renderTimeline();
    },
    (error) => console.error("Chat list subscription error", error)
  );
}

function subscribeToSelectedChat(chatId) {
  if (unsubscribeMessages) {
    unsubscribeMessages();
    unsubscribeMessages = null;
  }
  if (unsubscribeActivity) {
    unsubscribeActivity();
    unsubscribeActivity = null;
  }

  if (!chatId) {
    renderTimeline();
    renderDetails();
    return;
  }

  const chatRef = doc(db, "chats", chatId);
  messagesReady = false;

  unsubscribeMessages = onSnapshot(
    query(collection(chatRef, "messages"), orderBy("ts", "asc")),
    (snapshot) => {
      const chat = state.chats.get(chatId);
      if (!chat) return;

      const messages = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          sender: data.sender || "system",
          text: data.text || "",
          attachments: Array.isArray(data.attachments)
            ? data.attachments.map((file) => ({
                ...file,
                friendlySize: file.friendlySize || formatFileSize(file.size || 0),
              }))
            : [],
          ts: toMillis(data.ts),
        };
      });

      if (messagesReady) {
        snapshot.docChanges().forEach((change) => {
          if (
            change.type === "added" &&
            change.doc.data().sender === "visitor"
          ) {
            playNotificationSound();
          }
        });
      }

      chat.messages = messages;
      chat.messagesLoaded = true;
      state.chats.set(chatId, chat);
      renderTimeline();
      messagesReady = true;
    },
    (error) => console.error("Messages subscription error", error)
  );

  unsubscribeActivity = onSnapshot(
    query(collection(chatRef, "activity"), orderBy("ts", "desc"), limit(25)),
    (snapshot) => {
      const chat = state.chats.get(chatId);
      if (!chat) return;
      chat.activity = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          title: data.title || "",
          detail: data.detail || "",
          ts: toMillis(data.ts),
        };
      });
      chat.activityLoaded = true;
      state.chats.set(chatId, chat);
      renderDetails();
    },
    (error) => console.error("Activity subscription error", error)
  );
}

function setupUIHandlers() {
  conversationListEl.addEventListener("click", (event) => {
    const card = event.target.closest(".conversation-card");
    if (!card) return;
    const id = card.dataset.id;
    if (!id || id === state.selectedId) return;
    state.selectedId = id;
    state.pendingAttachments = [];
    subscribeToSelectedChat(id);
    renderConversationList();
    renderTimeline();
    renderDetails();
    renderAttachmentPreview();
  });

  chatForm.addEventListener("submit", sendAgentMessage);
  messageInput.addEventListener("input", autoResizeTextarea);

  cannedResponseSelect.addEventListener("change", () => {
    const value = cannedResponseSelect.value;
    if (!value) return;
    messageInput.value = `${messageInput.value ? `${messageInput.value.trim()} ` : ""}${value}`;
    autoResizeTextarea();
    cannedResponseSelect.value = "";
  });

  fileInput.addEventListener("change", (event) => {
    const files = Array.from(event.target.files || []);
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_SIZE) {
        alert(`${file.name} exceeds the 5MB limit.`);
        continue;
      }
      state.pendingAttachments.push({
        id: generateId(),
        file,
        name: file.name,
        size: file.size,
        friendlySize: formatFileSize(file.size),
        type: file.type,
        extension: extractExtension(file.name),
      });
    }
    fileInput.value = "";
    renderAttachmentPreview();
  });

  assignButton.addEventListener("click", assignChat);
  resolveButton.addEventListener("click", toggleResolve);
  deleteButton.addEventListener("click", deleteConversation);
  saveNoteButton.addEventListener("click", saveAgentNote);
  scheduleFollowupButton.addEventListener("click", openFollowupModal);
  cancelFollowupButton.addEventListener("click", closeFollowupModal);
  closeModalButton.addEventListener("click", closeFollowupModal);
  followupForm.addEventListener("submit", submitFollowup);

  searchInput.addEventListener("input", (event) => {
    state.search = event.target.value.toLowerCase();
    renderConversationList();
  });

  filterChips.forEach((chip) =>
    chip.addEventListener("click", () => {
      filterChips.forEach((btn) => btn.classList.remove("chip--active"));
      chip.classList.add("chip--active");
      state.filter = chip.dataset.filter || "all";
      renderConversationList();
    })
  );

  messageInput.addEventListener("focus", () => {
    if (!notificationPrimed) {
      primeNotificationAudio();
      notificationPrimed = true;
    }
  });
}

async function sendAgentMessage(event) {
  event.preventDefault();
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;

  const text = messageInput.value.trim();
  if (!text && state.pendingAttachments.length === 0) return;

  setComposerEnabled(false);
  try {
    const attachments = await uploadPendingAttachments(chat.id, "agent");
    const ts = serverTimestamp();
    const messagePayload = {
      sender: "agent",
      text,
      ts,
    };
    if (attachments.length) {
      messagePayload.attachments = attachments;
    }
    await addDoc(collection(doc(db, "chats", chat.id), "messages"), messagePayload);

    const preview =
      text ||
      (attachments.length
        ? `${attachments.length} file${attachments.length > 1 ? "s" : ""}`
        : "Message");

    await updateDoc(doc(db, "chats", chat.id), {
      updatedAt: ts,
      lastMessagePreview: preview,
      lastMessageSender: "agent",
      lastMessageTs: ts,
    });

    await logActivity(
      chat.id,
      text ? "Agent reply" : "Agent shared files",
      text ? text.slice(0, 120) : attachments.map((file) => file.name).join(", ")
    );

    messageInput.value = "";
    autoResizeTextarea();
    state.pendingAttachments = [];
    renderAttachmentPreview();
  } catch (error) {
    console.error("Failed to send agent message", error);
    alert("Unable to send message. Please try again.");
  } finally {
    setComposerEnabled(true);
  }
}

async function uploadPendingAttachments(chatId, senderRole) {
  if (!state.pendingAttachments.length) return [];

  const uploads = [];
  for (const attachment of state.pendingAttachments) {
    const safeName = sanitizeFileName(attachment.name);
    const path = `chats/${chatId}/${senderRole}/${Date.now()}_${attachment.id}_${safeName}`;
    const ref = storageRef(storage, path);
    await uploadBytes(ref, attachment.file, {
      contentType: attachment.type || "application/octet-stream",
    });
    const url = await getDownloadURL(ref);
    uploads.push({
      id: attachment.id,
      name: attachment.name,
      size: attachment.size,
      friendlySize: attachment.friendlySize,
      type: attachment.type,
      extension: attachment.extension,
      url,
      storagePath: path,
    });
  }

  return uploads;
}

async function assignChat() {
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;

  const current = chat.assignedTo === "Unassigned" ? "" : chat.assignedTo;
  const assignedTo = prompt("Assign to agent:", current);
  if (assignedTo === null) return;
  const trimmed = assignedTo.trim() || "Unassigned";

  try {
    await updateDoc(doc(db, "chats", chat.id), {
      assignedTo: trimmed,
      updatedAt: serverTimestamp(),
    });
    await logActivity(
      chat.id,
      "Assignment updated",
      trimmed === "Unassigned" ? "Marked unassigned" : `Assigned to ${trimmed}`
    );
  } catch (error) {
    console.error("Failed to assign chat", error);
    alert("Unable to update assignment. Please try again.");
  }
}

async function toggleResolve() {
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;
  const nextStatus = chat.status === "closed" ? "open" : "closed";

  try {
    await updateDoc(doc(db, "chats", chat.id), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    await logActivity(
      chat.id,
      "Chat status updated",
      nextStatus === "closed" ? "Marked as resolved" : "Reopened conversation"
    );
  } catch (error) {
    console.error("Failed to update status", error);
    alert("Unable to update chat status. Please try again.");
  }
}

async function deleteConversation() {
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;
  const confirmed = confirm(
    "Delete this conversation permanently? This cannot be undone."
  );
  if (!confirmed) return;

  setComposerEnabled(false);
  try {
    const chatRef = doc(db, "chats", chat.id);
    const messagesSnap = await getDocs(collection(chatRef, "messages"));
    for (const messageDoc of messagesSnap.docs) {
      const data = messageDoc.data();
      if (Array.isArray(data.attachments)) {
        for (const file of data.attachments) {
          if (file.storagePath) {
            try {
              await deleteObject(storageRef(storage, file.storagePath));
            } catch (error) {
              console.warn("Unable to delete attachment", error);
            }
          }
        }
      }
      await deleteDoc(messageDoc.ref);
    }

    const activitySnap = await getDocs(collection(chatRef, "activity"));
    for (const activityDoc of activitySnap.docs) {
      await deleteDoc(activityDoc.ref);
    }

    await deleteDoc(chatRef);
  } catch (error) {
    console.error("Failed to delete chat", error);
    alert("Unable to delete conversation. Please try again.");
  } finally {
    setComposerEnabled(true);
  }
}

async function saveAgentNote() {
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;
  const note = notesTextarea.value.trim();

  try {
    await updateDoc(doc(db, "chats", chat.id), {
      agentNote: note,
      updatedAt: serverTimestamp(),
    });
    await logActivity(
      chat.id,
      "Agent note updated",
      note ? note.slice(0, 120) : "Note cleared"
    );
    saveNoteButton.textContent = "Saved";
    setTimeout(() => (saveNoteButton.textContent = "Save Note"), 1500);
  } catch (error) {
    console.error("Failed to save note", error);
    alert("Unable to save note. Please try again.");
  }
}

function openFollowupModal() {
  if (!state.chats.get(state.selectedId)) return;
  followupModal.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeFollowupModal() {
  followupModal.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  followupForm.reset();
}

async function submitFollowup(event) {
  event.preventDefault();
  const chat = state.chats.get(state.selectedId);
  if (!chat) return;

  const date = document.getElementById("followup-date").value;
  const time = document.getElementById("followup-time").value;
  const note = document.getElementById("followup-note").value.trim();
  if (!date || !time || !note) return;

  try {
    const followUp = { date, time, note };
    await updateDoc(doc(db, "chats", chat.id), {
      followUp,
      updatedAt: serverTimestamp(),
    });
    await logActivity(
      chat.id,
      "Follow-up scheduled",
      `${date} ${time} • ${note}`
    );
    closeFollowupModal();
  } catch (error) {
    console.error("Failed to set follow-up", error);
    alert("Unable to schedule follow-up. Please try again.");
  }
}

function renderConversationList() {
  conversationListEl.innerHTML = "";
  const chats = getVisibleChats();
  if (!state.selectedId && chats.length) {
    state.selectedId = chats[0].id;
    subscribeToSelectedChat(state.selectedId);
  }

  if (chats.length === 0) {
    const empty = document.createElement("div");
    empty.className = "conversation-empty-state";
    empty.textContent = "No conversations yet.";
    conversationListEl.appendChild(empty);
    return;
  }

  chats.forEach((chat) => {
    const card = document.createElement("article");
    card.className = "conversation-card";
    card.dataset.id = chat.id;
    if (chat.id === state.selectedId) {
      card.classList.add("conversation-card--active");
    }

    const lastUpdate = chat.lastMessageTs
      ? formatRelativeTime(chat.lastMessageTs)
      : chat.updatedAt
      ? formatRelativeTime(chat.updatedAt)
      : "No messages";
    const statusLabel = chat.status === "closed" ? "Closed" : "Open";
    const assignedLabel = chat.assignedTo
      ? `Agent - ${chat.assignedTo}`
      : "Unassigned";
    const emailMarkup =
      chat.visitorEmail && chat.visitorEmail !== "-"
        ? `<div class="conversation-card__meta conversation-card__meta--single"><span>${chat.visitorEmail}</span></div>`
        : `<div class="conversation-card__meta conversation-card__meta--single"><span>No email provided</span></div>`;
    const preview = chat.lastMessagePreview
      ? chat.lastMessagePreview
      : "No messages yet";

    card.innerHTML = `
      <div class="conversation-card__title">
        <h2>${chat.visitorName}</h2>
        <span class="badge ${chat.priority === "urgent" ? "badge--urgent" : ""}">${chat.channel}</span>
      </div>
      <div class="conversation-card__meta">
        <span>${statusLabel}</span>
        <span>${lastUpdate}</span>
      </div>
      <div class="conversation-card__meta">
        <span>${assignedLabel}</span>
      </div>
      <div class="conversation-card__meta conversation-card__meta--single">
        <span>${preview}</span>
      </div>
      ${emailMarkup}
    `;

    conversationListEl.appendChild(card);
  });
}

function renderTimeline() {
  timelineEl.innerHTML = "";
  const chat = state.chats.get(state.selectedId);
  if (!chat) {
    const empty = document.createElement("div");
    empty.className = "message-group";
    empty.textContent = "Select a chat to view messages.";
    timelineEl.appendChild(empty);
    setComposerEnabled(false);
    return;
  }

  if (!chat.messagesLoaded) {
    const loading = document.createElement("div");
    loading.className = "message-group";
    loading.textContent = "Loading conversation…";
    timelineEl.appendChild(loading);
    setComposerEnabled(false);
    return;
  }

  const messages = chat.messages.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0));
  if (messages.length === 0) {
    const welcome = document.createElement("div");
    welcome.className = "message-group";
    welcome.textContent = "No messages yet. Say hello to the customer.";
    timelineEl.appendChild(welcome);
  }

  messages.forEach((message) => {
    const group = document.createElement("div");
    group.className = "message-group";

    if (message.sender !== "system") {
      const meta = document.createElement("div");
      meta.className = "message-meta";
      const senderName =
        message.sender === "agent" ? "You" : chat.visitorName || "Visitor";
      meta.innerHTML = `<strong>${senderName}</strong> <span>${formatMessageTimestamp(
        message.ts
      )}</span>`;
      group.appendChild(meta);
    }

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    if (message.sender === "agent") {
      bubble.classList.add("message-bubble--agent");
    } else if (message.sender === "system") {
      bubble.classList.add("message-bubble--system");
    }
    bubble.textContent =
      message.text ||
      (message.attachments && message.attachments.length ? "Sent attachments" : "");
    group.appendChild(bubble);

    if (Array.isArray(message.attachments) && message.attachments.length) {
      const list = document.createElement("div");
      list.className = "message-attachments";
      message.attachments.forEach((file) => {
        const link = document.createElement("a");
        link.className = "message-attachment";
        link.href = file.url || file.dataUrl || "#";
        link.download = file.name;
        link.target = "_blank";
        link.rel = "noopener";

        if ((file.type || "").startsWith("image/") && (file.url || file.dataUrl)) {
          const img = document.createElement("img");
          img.className = "message-attachment__thumb";
          img.src = file.url || file.dataUrl;
          img.alt = file.name;
          link.appendChild(img);
        } else {
          const placeholder = document.createElement("div");
          placeholder.className = "message-attachment__thumb";
          placeholder.textContent = (file.extension || "FILE").slice(0, 4);
          placeholder.style.display = "flex";
          placeholder.style.alignItems = "center";
          placeholder.style.justifyContent = "center";
          placeholder.style.fontSize = "0.7rem";
          placeholder.style.color = "rgba(255,255,255,0.7)";
          link.appendChild(placeholder);
        }

        const meta = document.createElement("div");
        meta.className = "message-attachment__meta";
        meta.innerHTML = `<strong>${file.name}</strong><span>${
          file.friendlySize || formatFileSize(file.size || 0)
        }</span>`;
        link.appendChild(meta);

        list.appendChild(link);
      });
      group.appendChild(list);
    }

    timelineEl.appendChild(group);
  });

  timelineEl.scrollTop = timelineEl.scrollHeight;
  setComposerEnabled(chat.status !== "closed");
}

function renderDetails() {
  const chat = state.chats.get(state.selectedId);
  if (!chat) {
    chatCustomerNameEl.textContent = "Customer Name";
    emailEl.textContent = "-";
    memberIdEl.textContent = "-";
    tierEl.textContent = "-";
    ltvEl.textContent = "-";
    languageEl.textContent = "-";
    activityListEl.innerHTML = "";
    notesTextarea.value = "";
    resolveButton.textContent = "Mark Resolved";
    setComposerEnabled(false);
    return;
  }

  chatCustomerNameEl.textContent = chat.visitorName || "Visitor";
  emailEl.textContent = chat.visitorEmail || "-";
  memberIdEl.textContent = chat.id;
  tierEl.textContent = chat.priority === "urgent" ? "VIP" : "Standard";
  ltvEl.textContent = chat.followUp ? "Follow-up scheduled" : "—";
  languageEl.textContent = "English";

  const desiredNote = chat.agentNote || "";
  if (notesTextarea.value !== desiredNote) {
    notesTextarea.value = desiredNote;
  }

  resolveButton.textContent = chat.status === "closed" ? "Reopen Chat" : "Mark Resolved";

  activityListEl.innerHTML = "";
  const activity = Array.isArray(chat.activity) ? chat.activity : [];
  if (activity.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "No recent actions yet.";
    activityListEl.appendChild(empty);
  } else {
    activity.forEach((item) => {
      const li = document.createElement("li");
      li.innerHTML = `<strong>${item.title}</strong><span>${item.detail || ""}</span><time>${formatRelativeTime(
        item.ts
      )}</time>`;
      activityListEl.appendChild(li);
    });
  }
}

function renderAttachmentPreview() {
  attachmentPreview.innerHTML = "";
  if (state.pendingAttachments.length === 0) {
    attachmentPreview.hidden = true;
    return;
  }

  state.pendingAttachments.forEach((file) => {
    const chip = document.createElement("span");
    chip.className = "agent-attachment-chip";
    chip.textContent = `${file.name} (${file.friendlySize})`;
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.setAttribute("aria-label", `Remove ${file.name}`);
    removeBtn.textContent = "x";
    removeBtn.addEventListener("click", () => {
      state.pendingAttachments = state.pendingAttachments.filter((item) => item.id !== file.id);
      renderAttachmentPreview();
    });
    chip.appendChild(removeBtn);
    attachmentPreview.appendChild(chip);
  });

  attachmentPreview.hidden = false;
}

function getVisibleChats() {
  const search = state.search;
  const filter = state.filter;
  return Array.from(state.chats.values())
    .filter((chat) => {
      if (filter === "open") return chat.status !== "closed";
      if (filter === "resolved") return chat.status === "closed";
      if (filter === "pending") return chat.status === "open";
      return true;
    })
    .filter((chat) => {
      if (!search) return true;
      return (
        chat.visitorName.toLowerCase().includes(search) ||
        (chat.visitorEmail && chat.visitorEmail.toLowerCase().includes(search)) ||
        chat.id.toLowerCase().includes(search)
      );
    })
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function autoResizeTextarea() {
  messageInput.style.height = "auto";
  messageInput.style.height = `${messageInput.scrollHeight}px`;
}

function setComposerEnabled(enabled) {
  sendButton.disabled = !enabled;
  messageInput.disabled = !enabled;
  fileInput.disabled = !enabled;
}

function formatRelativeTime(ts) {
  if (!ts) return "";
  const diffMs = Date.now() - ts;
  const diffMinutes = Math.floor(diffMs / 60000);
  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString();
}

function formatMessageTimestamp(ts) {
  if (!ts) return "";
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `Today, ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `Yesterday, ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

function formatFileSize(size) {
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (size >= 1024) {
    return `${Math.round(size / 1024)} KB`;
  }
  return `${size} B`;
}

function extractExtension(name) {
  const parts = name.split(".");
  const ext = parts.length > 1 ? parts.pop().toUpperCase() : "FILE";
  return ext.length > 4 ? ext.slice(0, 4) : ext;
}

function generateId() {
  return `att_${Math.random().toString(16).slice(2, 10)}`;
}

function playNotificationSound() {
  try {
    notificationAudio.currentTime = 0;
    notificationAudio.play().catch(() => {});
  } catch (_) {
    // Ignore autoplay restrictions.
  }
}

function primeNotificationAudio() {
  try {
    notificationAudio.muted = true;
    notificationAudio.play()
      .then(() => {
        notificationAudio.pause();
        notificationAudio.currentTime = 0;
        notificationAudio.muted = false;
      })
      .catch(() => {
        notificationAudio.muted = false;
      });
  } catch (_) {
    notificationAudio.muted = false;
  }
}

async function logActivity(chatId, title, detail) {
  try {
    await addDoc(collection(doc(db, "chats", chatId), "activity"), {
      title,
      detail: detail || "",
      ts: serverTimestamp(),
    });
  } catch (error) {
    console.warn("Unable to record activity", error);
  }
}

function sanitizeFileName(name) {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function toMillis(value) {
  if (!value) return Date.now();
  if (typeof value.toMillis === "function") return value.toMillis();
  return Number(value) || Date.now();
}

function normalizeChatDoc(docSnap) {
  const data = docSnap.data();
  return {
    id: docSnap.id,
    visitorName: data.visitorName || "Visitor",
    visitorEmail: data.visitorEmail || "-",
    status: data.status || "open",
    allowUploads: data.allowUploads !== false,
    agentNote: data.agentNote || "",
    followUp: data.followUp || null,
    channel: data.channel || "Web chat",
    priority: data.priority || "normal",
    assignedTo: data.assignedTo || "Unassigned",
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
    lastMessagePreview: data.lastMessagePreview || "",
    lastMessageSender: data.lastMessageSender || "",
    lastMessageTs: toMillis(data.lastMessageTs),
    messages: [],
    messagesLoaded: false,
    activity: [],
    activityLoaded: false,
  };
}
