/* Shared Firebase setup and role helpers for the dashboards. */
const firebaseConfig = {
  apiKey: "AIzaSyDubQdKKO_NATLvkYcBIdxpalZo15yfDrM",
  authDomain: "godavari-pushkaralu-guide-2.firebaseapp.com",
  projectId: "godavari-pushkaralu-guide-2",
  storageBucket: "godavari-pushkaralu-guide-2.firebasestorage.app",
  messagingSenderId: "423579810950",
  appId: "1:423579810950:web:f4b9c70d69c02845476507"
};
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

/* Returns "admin", "volunteer" or null (no access). */
async function getRole(user) {
  try {
    const u = await db.collection("users").doc(user.uid).get();
    if (u.exists) {
      const d = u.data();
      if (d.active === false) return null;
      if (d.role === "admin" || d.role === "volunteer") return d.role;
      return null;
    }
    const v = await db.collection("volunteers").doc(user.uid).get(); // volunteers made before the dashboard
    return v.exists ? "volunteer" : null;
  } catch (e) { return null; }
}

/* Volunteers type a short username; admins can type a full email. */
function emailFor(x) {
  x = (x || "").trim();
  return x.indexOf("@") > -1 ? x : x + "@volunteer.pushkaralu.app";
}

/* Put at the top of a dashboard page: only the listed roles get in. */
function guard(allowed, onReady) {
  auth.onAuthStateChanged(async function (u) {
    if (!u) { location.replace("index.html"); return; }
    const r = await getRole(u);
    if (!r || allowed.indexOf(r) < 0) { await auth.signOut(); location.replace("index.html?denied=1"); return; }
    onReady(u, r);
  });
}
function logout() { auth.signOut().then(function () { location.replace("index.html"); }); }
