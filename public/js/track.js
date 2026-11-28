// Cookie-freie Statistik: schickt nur "Seite aufgerufen", "Foto geöffnet" und
// "YouTube gestartet" an den eigenen Server. Keine Cookies, kein localStorage.
// Wer im Browser "Do Not Track" oder "Global Privacy Control" aktiviert hat, wird nicht gezählt.
(function () {
  var optOut = navigator.doNotTrack === "1" || window.doNotTrack === "1" || navigator.globalPrivacyControl === true;

  function send(payload) {
    if (optOut) return;
    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon("/api/event", new Blob([body], { type: "application/json" }))) return;
    } catch (e) {}
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: body, keepalive: true, credentials: "same-origin" }).catch(function () {});
  }

  window.portfolioTrack = function (type, item) {
    send({ t: type, item: item });
  };

  // Seitenaufruf (Referrer nur als Herkunft, z.B. instagram.com – der Server speichert nur den Host)
  send({ t: "pageview", ref: document.referrer || "" });
})();
