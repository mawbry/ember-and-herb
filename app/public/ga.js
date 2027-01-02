// Google Tag Manager (container GTM-TG8GZV84) with Google consent mode.
// Analytics cookies start denied for visitors in the EU/EEA, the UK and
// Switzerland, where the law asks for consent first, and granted elsewhere.
// No ad cookies anywhere: the site has no ads (Matt, 2 Jan 2027).
window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }
gtag("consent", "default", {
  ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied",
  analytics_storage: "granted",
});
gtag("consent", "default", {
  analytics_storage: "denied",
  region: ["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL",
           "PL","PT","RO","SK","SI","ES","SE","IS","LI","NO","GB","CH"],
});
dataLayer.push({ "gtm.start": new Date().getTime(), event: "gtm.js" });
(function () {
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://www.googletagmanager.com/gtm.js?id=GTM-TG8GZV84";
  document.head.appendChild(s);
})();
