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
let myPlayerName = "";
let createdRoomFlag = false;
let currentRoomId = null;
let isHost = false;
let roomMeta = {};
let playersData = {};
let secretsCache = {};
let cloudBankData = {};
let myTargetUid = null;
const secretUnsubscribers = new Map();

const checkboxContainer = document.getElementById("category-checkboxes");
const categorySelect = document.getElementById("new-item-category");

// 一鍵複製房號
const copyRoomBtn = document.getElementById("copy-room-btn");
copyRoomBtn.onclick = async () => {
  if (!currentRoomId) return;
  try {
    await navigator.clipboard.writeText(currentRoomId);
    copyRoomBtn.textContent = "已複製！";
    setTimeout(() => { copyRoomBtn.textContent = "複製房號"; }, 1500);
  } catch {
    alert(`房號為：${currentRoomId}`);
  }
};

// 初始化分類下拉選單
Object.entries(CHARACTER_BANK).forEach(([key, info]) => {
  const option = document.createElement("option");
  option.value = key;
  option.textContent = info.label;
  categorySelect.appendChild(option);
});

// 合併靜態與雲端題庫並去重
function getMergedCategoryItems(categoryKey) {
  const staticItems = CHARACTER_BANK[categoryKey]?.items || [];
  const cloudRaw = cloudBankData[categoryKey] || {};
  const cloudItems = Object.values(cloudRaw)
    .filter(entry => entry && typeof entry.name === "string")
    .map(entry => entry.name.trim());

  return Array.from(new Set([...staticItems, ...cloudItems]));
}

// 渲染分類勾選框並即時更新總題數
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
  if (existingItems.some(name => name.toLowerCase() === rawName.toLowerCase())) {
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
  myPlayerName = playerName;
  createdRoomFlag = createAsHost;
  currentRoomId = roomId;
  isHost = createAsHost;

  const defaultCats = Object.keys(CHARACTER_BANK);
  const myPlayerRef = ref(db, `rooms/${roomId}/players/${myUid}`);
  const initialPlayerObj = {
    name: playerName,
    categories: defaultCats,
    submitted: false,
    guessed: false
  };

  if (createAsHost) {
    await set(ref(db, `rooms/${roomId}/meta`), { hostUid: myUid, status: "lobby" });
    roomMeta = { hostUid: myUid, status: "lobby" };
  }

  await set(myPlayerRef, initialPlayerObj);
  playersData = { [myUid]: initialPlayerObj };
  onDisconnect(myPlayerRef).remove();

  document.getElementById("lobby-view").classList.add("hidden");
  document.getElementById("game-workspace").classList.remove("hidden");
  document.getElementById("room-badge").classList.remove("hidden");
  document.getElementById("display-room-id").textContent = roomId;
  renderBoard();

  // 監聽連線狀態，瀏覽器重連後自動補回玩家資料與房主權限
  onValue(ref(db, ".info/connected"), async (connSnap) => {
    if (connSnap.val() === true && currentRoomId && myUid) {
      onDisconnect(myPlayerRef).remove();

      const playerSnap = await get(myPlayerRef);
      if (!playerSnap.exists()) {
        const selectedCats = Array.from(checkboxContainer.querySelectorAll("input:checked")).map(el => el.value);
        await set(myPlayerRef, {
          name: myPlayerName,
          categories: selectedCats.length > 0 ? selectedCats : defaultCats,
          submitted: false,
          guessed: false
        });
      }

      if (createdRoomFlag) {
        const metaSnap = await get(ref(db, `rooms/${currentRoomId}/meta`));
        if (!metaSnap.exists() || !metaSnap.val().hostUid) {
          await set(ref(db, `rooms/${currentRoomId}/meta`), { hostUid: myUid, status: "lobby" });
        }
      }
    }
  });

  // 監聽全站雲端靈感題庫
  onValue(ref(db, "customBank"), (snap) => {
    cloudBankData = snap.val() || {};
    renderCategoryCheckboxes();
  });

  // 監聽自己被分配到的出題對象（僅自己可讀）
  onValue(ref(db, `rooms/${roomId}/targets/${myUid}`), (snap) => {
    const newTarget = snap.val();
    if (newTarget !== myTargetUid) {
      myTargetUid = newTarget;
      document.getElementById("custom-secret-input").value = "";
      document.getElementById("submit-feedback").textContent = "";
    }
    renderBoard();
  });

  // 監聽房間狀態，進入 playing 階段時立即掛載謎底讀取監聽器
  onValue(ref(db, `rooms/${roomId}/meta`), (snap) => {
    if (snap.exists()) {
      roomMeta = snap.val();
    }
    isHost = roomMeta.hostUid === myUid || createdRoomFlag;
    if (roomMeta.status === "playing") {
      syncSecretListeners();
    } else {
      clearSecretListeners();
    }
    renderBoard();
  });

  onValue(ref(db, `rooms/${roomId}/players`), (snap) => {
    playersData = snap.val() || {};
    if (roomMeta.status === "playing") {
      syncSecretListeners();
    }
    renderBoard();
  });
}

function clearSecretListeners() {
  secretUnsubscribers.forEach(unsub => unsub());
  secretUnsubscribers.clear();
  secretsCache = {};
}

// 僅在猜題階段監聽有權限讀取的謎底節點
function syncSecretListeners() {
  Object.entries(playersData).forEach(([uid, player]) => {
    const canRead = uid !== myUid || player.guessed === true;
    if (canRead && !secretUnsubscribers.has(uid)) {
      const unsub = onValue(ref(db, `rooms/${currentRoomId}/secrets/${uid}`), (snap) => {
        secretsCache[uid] = snap.val();
        renderBoard();
      });
      secretUnsubscribers.set(uid, unsub);
    }
  });
}

// 房主執行錯位環狀配對，分配每位玩家的出題對象
document.getElementById("assign-targets-btn").onclick = async () => {
  const uids = Object.keys(playersData);
  if (uids.length < 2) {
    return alert("至少需要 2 位玩家才能互相出題！");
  }

  const shuffled = [...uids];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const targetsMap = {};
  for (let i = 0; i < shuffled.length; i++) {
    const writer = shuffled[i];
    const target = shuffled[(i + 1) % shuffled.length];
    targetsMap[writer] = target;
  }

  const updates = {};
  updates[`rooms/${currentRoomId}/targets`] = targetsMap;
  updates[`rooms/${currentRoomId}/secrets`] = null;
  updates[`rooms/${currentRoomId}/meta/hostUid`] = myUid;
  updates[`rooms/${currentRoomId}/meta/status`] = "writing";
  uids.forEach(uid => {
    updates[`rooms/${currentRoomId}/players/${uid}/submitted`] = false;
    updates[`rooms/${currentRoomId}/players/${uid}/guessed`] = false;
  });

  await update(ref(db), updates);
};

// 根據出題對象勾選的熟悉領域，隨機抽取一個靈感角色
document.getElementById("inspire-btn").onclick = () => {
  if (!myTargetUid || !playersData[myTargetUid]) return;
  const targetPlayer = playersData[myTargetUid];
  const cats = targetPlayer.categories && targetPlayer.categories.length > 0
    ? targetPlayer.categories
    : Object.keys(CHARACTER_BANK);

  let pool = [];
  cats.forEach(c => {
    if (CHARACTER_BANK[c]) {
      pool.push(...getMergedCategoryItems(c));
    }
  });

  if (pool.length === 0) {
    return alert("對方勾選的領域目前沒有內建題目，請直接手動輸入！");
  }

  const randomName = pool[Math.floor(Math.random() * pool.length)];
  document.getElementById("custom-secret-input").value = randomName;
};

// 送出為指定朋友準備的謎底
const submitSecretBtn = document.getElementById("submit-secret-btn");
const customSecretInput = document.getElementById("custom-secret-input");

async function handleSubmitSecret() {
  if (!myTargetUid || !playersData[myTargetUid]) {
    return alert("找不到出題對象，請等待房主重新分配");
  }
  const secretName = customSecretInput.value.trim();
  if (!secretName) return alert("請先輸入要給對方的題目人名！");
  if (secretName.length > 25) return alert("人名請勿超過 25 個字元");

  submitSecretBtn.disabled = true;
  submitSecretBtn.textContent = "送出中...";
  try {
    const updates = {};
    updates[`rooms/${currentRoomId}/secrets/${myTargetUid}`] = secretName;
    updates[`rooms/${currentRoomId}/players/${myUid}/submitted`] = true;
    await update(ref(db), updates);

    document.getElementById("submit-feedback").textContent =
      `已將「${secretName}」設定給 ${playersData[myTargetUid].name}（正式開始前仍可隨時修改覆蓋）`;
  } catch (err) {
    console.error("送出題目失敗：", err);
    alert("送出題目失敗：" + err.message);
  } finally {
    submitSecretBtn.disabled = false;
    submitSecretBtn.textContent = "送出題目";
  }
}

submitSecretBtn.onclick = handleSubmitSecret;
customSecretInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleSubmitSecret();
});

// 房主宣布全員出題完畢，進入正式猜題階段
document.getElementById("start-guessing-btn").onclick = async () => {
  const playerList = Object.values(playersData);
  const allSubmitted = playerList.every(p => p.submitted === true);
  if (!allSubmitted) {
    if (!confirm("還有玩家尚未送出題目，確定要強制開始嗎？（未收到題目的人將顯示空白）")) {
      return;
    }
  }
  await update(ref(db), {
    [`rooms/${currentRoomId}/meta/status`]: "playing"
  });
};

// 返回大廳重設
async function resetToLobby() {
  clearSecretListeners();
  myTargetUid = null;
  const updates = {};
  updates[`rooms/${currentRoomId}/secrets`] = null;
  updates[`rooms/${currentRoomId}/targets`] = null;
  updates[`rooms/${currentRoomId}/meta/status`] = "lobby";
  Object.keys(playersData).forEach(uid => {
    updates[`rooms/${currentRoomId}/players/${uid}/submitted`] = false;
    updates[`rooms/${currentRoomId}/players/${uid}/guessed`] = false;
  });
  await update(ref(db), updates);
}

document.getElementById("back-to-lobby-btn").onclick = resetToLobby;
document.getElementById("reset-room-btn").onclick = resetToLobby;

function renderBoard() {
  const status = roomMeta.status || "lobby";
  const isLobby = status === "lobby";
  const isWriting = status === "writing";
  const isPlaying = status === "playing";

  document.getElementById("setup-panel").classList.toggle("hidden", !isLobby);
  document.getElementById("writing-panel").classList.toggle("hidden", !isWriting);
  document.getElementById("players-grid").classList.toggle("hidden", isWriting);

  document.getElementById("assign-targets-btn").classList.toggle("hidden", !(isLobby && isHost));
  document.getElementById("lobby-waiting-hint").classList.toggle("hidden", !(isLobby && !isHost));
  document.getElementById("start-guessing-btn").classList.toggle("hidden", !(isWriting && isHost));
  document.getElementById("back-to-lobby-btn").classList.toggle("hidden", !(isWriting && isHost));
  document.getElementById("reset-room-btn").classList.toggle("hidden", !(isPlaying && isHost));

  if (isWriting) {
    const targetPlayer = myTargetUid ? playersData[myTargetUid] : null;
    const targetNameEl = document.getElementById("target-player-name");
    const targetTagsEl = document.getElementById("target-categories-list");

    if (targetPlayer) {
      targetNameEl.textContent = targetPlayer.name;
      const tagsHtml = (targetPlayer.categories || [])
        .map(c => `<span class="tag">${CHARACTER_BANK[c]?.label || c}</span>`)
        .join("");
      targetTagsEl.innerHTML = `<span class="sub-text" style="margin:0;">對方熟悉的領域：</span>${tagsHtml}`;
    } else {
      targetNameEl.textContent = "出題對象已離開房間，請房主返回大廳重新分配";
      targetTagsEl.innerHTML = "";
    }

    const statusListEl = document.getElementById("submission-status-list");
    statusListEl.innerHTML = "";
    let allDone = true;
    Object.entries(playersData).forEach(([uid, player]) => {
      if (!player.submitted) allDone = false;
      const pill = document.createElement("span");
      pill.className = `status-pill ${player.submitted ? "done" : "pending"}`;
      pill.textContent = `${player.name}${uid === myUid ? "（你）" : ""}：${player.submitted ? "已完成出題" : "思考中..."}`;
      statusListEl.appendChild(pill);
    });

    const startGuessingBtn = document.getElementById("start-guessing-btn");
    startGuessingBtn.textContent = allDone
      ? "全員出題完畢，正式開始猜題！"
      : "等待所有人完成出題（房主可點擊強制開始）";
    return;
  }

  const grid = document.getElementById("players-grid");
  grid.innerHTML = "";

  Object.entries(playersData).forEach(([uid, player]) => {
    const isMe = uid === myUid;
    const card = document.createElement("div");
    card.className = `player-card ${isMe ? "is-me" : ""}`;

    const tagsHtml = (player.categories || [])
      .map(c => `<span class="tag">${CHARACTER_BANK[c]?.label || c}</span>`)
      .join("");

    let secretText = "已就緒，等待分配出題...";
    if (isPlaying) {
      if (isMe && !player.guessed) {
        secretText = "？？？";
      } else if (!(uid in secretsCache)) {
        secretText = "讀取中...";
      } else {
        secretText = secretsCache[uid] || "（未設定題目）";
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
