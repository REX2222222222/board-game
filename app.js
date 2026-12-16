import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { getDatabase, ref, set, get, push, update, onValue, onDisconnect } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-database.js";
import { CHARACTER_BANK } from "./bank.js";

const firebaseConfig = {
  apiKey: "AIzaSyAnHt7_qn5523z1UYa1qytHRal3tha3dKg",
  authDomain: "board-games-4e61e.firebaseapp.com",
  databaseURL: "https://board-games-4e61e-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "board-games-4e61e",
  storageBucket: "board-games-4e61e.firebasestorage.app",
  messagingSenderId: "776979955748",
  appId: "1:776979955748:web:e8931e676f1646a18098b1"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let myUid = null;
let currentRoomId = null;
let isHost = false;
let roomMeta = {};
let playersData = {};
let secretsCache = {};
let cloudBankData = {};
const subscribedSecrets = new Set();

const checkboxContainer = document.getElementById("category-checkboxes");
const categorySelect = document.getElementById("new-item-category");

// 初始化分類下拉選單
Object.entries(CHARACTER_BANK).forEach(([key, info]) => {
  const option = document.createElement("option");
  option.value = key;
  option.textContent = info.label;
  categorySelect.appendChild(option);
});

// 合併靜態與雲端題庫，回傳去重後的項目清單（含出題者資訊）
function getMergedCategoryItems(categoryKey) {
  const staticItems = (CHARACTER_BANK[categoryKey]?.items || []).map(name => ({
    name,
    addedBy: null
  }));
  const cloudRaw = cloudBankData[categoryKey] || {};
  const cloudItems = Object.values(cloudRaw)
    .filter(entry => entry && typeof entry.name === "string")
    .map(entry => ({
      name: entry.name.trim(),
      addedBy: entry.addedBy || null
    }));

  const seen = new Set();
  const merged = [];
  for (const item of [...staticItems, ...cloudItems]) {
    if (!seen.has(item.name)) {
      seen.add(item.name);
      merged.push(item);
    }
  }
  return merged;
}

// 渲染分類勾選框並即時更新總題數，同時保留玩家當前的勾選狀態
function renderCategoryCheckboxes() {
  const previouslyChecked = new Set(
    Array.from(checkboxContainer.querySelectorAll("input:checked")).map(el => el.value)
  );
  const isInitialRender = checkboxContainer.children.length === 0;

  checkboxContainer.innerHTML = "";
  Object.entries(CHARACTER_BANK).forEach(([key, info]) => {
    const totalCount = getMergedCategoryItems(key).length;
    const isChecked = isInitialRender ? true : previouslyChecked.has(key);

    const label = document.createElement("label");
    label.className = "checkbox-item";
    label.innerHTML = `
      <input type="checkbox" value="${key}" ${isChecked ? "checked" : ""} />
      <span>${info.label}</span>
      <span class="count-pill">${totalCount} 題</span>
    `;
    checkboxContainer.appendChild(label);
  });
}

renderCategoryCheckboxes();

checkboxContainer.addEventListener("change", () => {
  if (!currentRoomId || !myUid) return;
  const selected = Array.from(checkboxContainer.querySelectorAll("input:checked")).map(el => el.value);
  set(ref(db, `rooms/${currentRoomId}/players/${myUid}/categories`), selected);
});

// 新增題目至雲端資料庫
const addItemBtn = document.getElementById("add-item-btn");
const newItemInput = document.getElementById("new-item-name");

async function handleAddCloudItem() {
  if (!myUid) return alert("請先進入房間再新增題目");
  const categoryKey = categorySelect.value;
  const rawName = newItemInput.value.trim();

  if (!rawName) return alert("請輸入人名或角色名稱");
  if (rawName.length > 25) return alert("名稱請勿超過 25 個字元");

  const existingItems = getMergedCategoryItems(categoryKey);
  if (existingItems.some(item => item.name.toLowerCase() === rawName.toLowerCase())) {
    return alert(`「${rawName}」已經存在於「${CHARACTER_BANK[categoryKey].label}」題庫中了！`);
  }

  addItemBtn.disabled = true;
  addItemBtn.textContent = "儲存中...";
  try {
    await push(ref(db, `customBank/${categoryKey}`), {
      name: rawName,
      addedBy: myUid
    });
    newItemInput.value = "";
  } catch (err) {
    console.error("新增雲端題目失敗：", err);
    alert("新增失敗：" + err.message);
  } finally {
    addItemBtn.disabled = false;
    addItemBtn.textContent = "新增至雲端";
  }
}

addItemBtn.onclick = handleAddCloudItem;
newItemInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleAddCloudItem();
});

// 建立新房間
const createBtn = document.getElementById("create-room-btn");
createBtn.onclick = async () => {
  const name = document.getElementById("player-name").value.trim();
  if (!name) return alert("請輸入暱稱");

  createBtn.disabled = true;
  createBtn.textContent = "連線建立中...";
  try {
    const roomId = Math.floor(1000 + Math.random() * 9000).toString();
    await enterRoom(roomId, name, true);
  } catch (err) {
    console.error("建立房間發生錯誤：", err);
    alert("建立房間失敗：" + err.message);
  } finally {
    createBtn.disabled = false;
    createBtn.textContent = "建立新房間";
  }
};

// 加入現有房間
const joinBtn = document.getElementById("join-room-btn");
joinBtn.onclick = async () => {
  const name = document.getElementById("player-name").value.trim();
  const roomId = document.getElementById("room-code-input").value.trim();
  if (!name || roomId.length !== 4) return alert("請輸入暱稱與 4 碼房號");

  joinBtn.disabled = true;
  joinBtn.textContent = "加入中...";
  try {
    await signInAnonymously(auth);
    const snap = await get(ref(db, `rooms/${roomId}/meta`));
    if (!snap.exists()) return alert("找不到此房間，請確認房號是否正確");
    await enterRoom(roomId, name, false);
  } catch (err) {
    console.error("加入房間發生錯誤：", err);
    alert("加入房間失敗：" + err.message);
  } finally {
    joinBtn.disabled = false;
    joinBtn.textContent = "加入房間";
  }
};

async function enterRoom(roomId, playerName, createAsHost) {
  const cred = await signInAnonymously(auth);
  myUid = cred.user.uid;
  currentRoomId = roomId;
  isHost = createAsHost;

  if (isHost) {
    await set(ref(db, `rooms/${roomId}/meta`), { hostUid: myUid, status: "lobby" });
    onDisconnect(ref(db, `rooms/${roomId}`)).remove();
  }

  const defaultCats = Object.keys(CHARACTER_BANK);
  const myPlayerRef = ref(db, `rooms/${roomId}/players/${myUid}`);
  await set(myPlayerRef, { name: playerName, categories: defaultCats, guessed: false });
  onDisconnect(myPlayerRef).remove();

  document.getElementById("lobby-view").classList.add("hidden");
  document.getElementById("game-workspace").classList.remove("hidden");
  document.getElementById("room-badge").classList.remove("hidden");
  document.getElementById("display-room-id").textContent = roomId;

  // 即時監聽全站雲端題庫變化
  onValue(ref(db, "customBank"), (snap) => {
    cloudBankData = snap.val() || {};
    renderCategoryCheckboxes();
  });

  onValue(ref(db, `rooms/${roomId}/meta`), (snap) => {
    roomMeta = snap.val() || {};
    isHost = roomMeta.hostUid === myUid;
    renderBoard();
  });

  onValue(ref(db, `rooms/${roomId}/players`), (snap) => {
    playersData = snap.val() || {};
    syncSecretListeners();
    renderBoard();
  });
}

// 只針對有權限讀取的節點建立獨立監聽
function syncSecretListeners() {
  Object.entries(playersData).forEach(([uid, player]) => {
    const canRead = uid !== myUid || player.guessed === true;
    if (canRead && !subscribedSecrets.has(uid)) {
      subscribedSecrets.add(uid);
      onValue(ref(db, `rooms/${currentRoomId}/secrets/${uid}`), (snap) => {
        secretsCache[uid] = snap.val();
        renderBoard();
      });
    }
  });
}

// 房主執行混合題庫隨機發牌（優先排除出題者本人提交的題目）
document.getElementById("start-game-btn").onclick = async () => {
  const playerEntries = Object.entries(playersData);
  const usedNames = new Set();
  const assignments = {};

  for (const [uid, info] of playerEntries) {
    const cats = info.categories && info.categories.length > 0 ? info.categories : Object.keys(CHARACTER_BANK);
    let combinedPool = [];
    cats.forEach(c => {
      if (CHARACTER_BANK[c]) {
        combinedPool.push(...getMergedCategoryItems(c));
      }
    });

    // 過濾掉本局已被其他人抽走的名字
    const availablePool = combinedPool.filter(item => !usedNames.has(item.name));
    if (availablePool.length === 0) {
      return alert(`玩家 ${info.name} 所選分類的可用題目不足，請多勾選其他分類或新增題目！`);
    }

    // 優先從非本人提交的題目中抽取，避免抽到自己剛寫的題目
    const nonSelfPool = availablePool.filter(item => item.addedBy !== uid);
    const finalPool = nonSelfPool.length > 0 ? nonSelfPool : availablePool;

    const chosen = finalPool[Math.floor(Math.random() * finalPool.length)].name;
    usedNames.add(chosen);
    assignments[uid] = chosen;
  }

  const updates = {};
  updates[`rooms/${currentRoomId}/secrets`] = assignments;
  updates[`rooms/${currentRoomId}/meta/status`] = "playing";
  playerEntries.forEach(([uid]) => {
    updates[`rooms/${currentRoomId}/players/${uid}/guessed`] = false;
  });
  await update(ref(db), updates);
};

document.getElementById("reset-room-btn").onclick = async () => {
  secretsCache = {};
  subscribedSecrets.clear();
  await set(ref(db, `rooms/${currentRoomId}/secrets`), null);
  await update(ref(db, `rooms/${currentRoomId}/meta`), { status: "lobby" });
};

function renderBoard() {
  const isPlaying = roomMeta.status === "playing";
  document.getElementById("setup-panel").classList.toggle("hidden", isPlaying);
  document.getElementById("start-game-btn").classList.toggle("hidden", !isHost);
  document.getElementById("waiting-hint").classList.toggle("hidden", isHost);
  document.getElementById("reset-room-btn").classList.toggle("hidden", !(isHost && isPlaying));

  const grid = document.getElementById("players-grid");
  grid.innerHTML = "";

  Object.entries(playersData).forEach(([uid, player]) => {
    const isMe = uid === myUid;
    const card = document.createElement("div");
    card.className = `player-card ${isMe ? "is-me" : ""}`;

    const tagsHtml = (player.categories || [])
      .map(c => `<span class="tag">${CHARACTER_BANK[c]?.label || c}</span>`)
      .join("");

    let secretText = "等待開局...";
    if (isPlaying) {
      if (isMe && !player.guessed) {
        secretText = "？？？";
      } else {
        secretText = secretsCache[uid] || "讀取中...";
      }
    }

    card.innerHTML = `
      <div>
        <strong>${player.name} ${isMe ? "（你）" : ""}</strong>
        <div style="margin-top:8px;">${tagsHtml}</div>
      </div>
      <div class="secret-box">${secretText}</div>
    `;

    if (isPlaying && isMe && !player.guessed) {
      const revealBtn = document.createElement("button");
      revealBtn.textContent = "我猜到了！揭曉我的身分";
      revealBtn.onclick = () => {
        if (confirm("確定要揭曉答案嗎？揭曉後你就會看到自己頭上的名字了。")) {
          set(ref(db, `rooms/${currentRoomId}/players/${myUid}/guessed`), true);
        }
      };
      card.appendChild(revealBtn);
    }

    grid.appendChild(card);
  });
}
