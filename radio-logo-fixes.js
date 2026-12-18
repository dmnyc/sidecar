/* Station logos Radio Browser has wrong, and the right ones.
 *
 * Sidecar shows whatever icon Radio Browser lists for a station, and a wrong one is a
 * wrong entry there (often a mistyped TuneIn or other directory ID, which shows another
 * station's logo). The real fix is upstream, in a merge request to
 * gitlab.com/radiobrowser/radio-database; this list covers the gap until it lands.
 *
 * TO ADD ONE: copy a line below and change it.
 *   station  the Radio Browser station UUID (the `stationuuid` in its API, or the id in
 *            the radio-browser.info page address), or the station's stream URL
 *   logo     the right logo, HTTPS, ideally on the station's own site
 *   why      a few words, so whoever reads this later knows what was wrong
 * Remove a line once Radio Browser has the fix; nothing else needs to change.
 */
(function (root) {
  'use strict';
  const FIXES = [
    // WFMU 91.1 FM: listed TuneIn ID s27581, which is WBRF's logo. Requested upstream in
    // radio-database merge request 687.
    { station: '18972386-6d5e-47d0-8524-665f0b5cf90c', logo: 'https://wfmu.org/images/wfmu_logo_94.gif', why: 'listed TuneIn ID is another station' },
    { station: 'dea1fe48-18c6-457b-bd00-a4dd9a31f5b4', logo: 'https://wfmu.org/images/wfmu_logo_94.gif', why: 'listed TuneIn ID is another station' },
  ];

  root.SidecarRadioLogoFixes = FIXES;
  if (typeof module !== 'undefined' && module.exports) module.exports = FIXES;
})(typeof self !== 'undefined' ? self : this);
