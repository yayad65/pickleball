/* Firebase settings for the shared, synced league (read by cloud.js).
   These values are not secret: Firebase's web settings are meant to be public, and firestore.rules is
   what decides who can see or change the league.

   Project: pickleball-pickleball (free Spark plan, no billing account). Site: https://pickleball-pickleball.web.app
   From Firebase console > Project settings > General > Your apps > Dink&Drive > Config.
   storageBucket, messagingSenderId and measurementId (Analytics) are left out on purpose: the app uses
   only Firestore and Google sign-in.

   Without this file (or with `web: null`), the app saves on the phone only, as it always has. */
window.FIREBASE_CONFIG = {
  web: {
    apiKey: 'AIzaSyCkrEYMqHpBecWFVqyqC8ynu9MbxUl5LN4',
    authDomain: 'pickleball-pickleball.firebaseapp.com',
    projectId: 'pickleball-pickleball',
    appId: '1:1047273961976:web:3a3ddf6eaa53aa77ecfe0d'
  },
  // Local emulator testing only (localhost). null: on this computer the page uses the real project.
  emulators: null,
  // Extra web addresses (besides *.web.app / *.firebaseapp.com) that should use the shared league.
  hosts: []
};
