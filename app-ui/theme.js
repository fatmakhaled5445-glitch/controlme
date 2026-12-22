// Runs before anything is drawn, so a light app never flashes dark.
(function () {
  var os = window.matchMedia ? matchMedia("(prefers-color-scheme: light)") : { matches: false }, sysDark = !os.matches;
  function pref() { try { return localStorage.getItem("mh:theme") || "dark"; } catch (e) { return "dark"; } }
  var T = window.Theme = {
    get pref() { return pref(); },
    get dark() { return pref() === "auto" ? sysDark : pref() !== "light"; },
    set: function (p) { try { localStorage.setItem("mh:theme", p); } catch (e) {} T.apply(); },
    system: function (dark) { sysDark = dark; T.apply(); },
    apply: function () { document.documentElement.dataset.theme = T.dark ? "dark" : "light"; if (T.changed) T.changed(T.dark); },
  };
  if (os.addEventListener) os.addEventListener("change", function () { sysDark = !os.matches; T.apply(); });
  T.apply();
})();
