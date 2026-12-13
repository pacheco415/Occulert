// Vercel Web Analytics initialization
// This script initializes Vercel Web Analytics for page view tracking
// For static sites deployed on Vercel with Analytics enabled
(function() {
  'use strict';
  
  // Initialize the analytics queue following Vercel's recommended pattern
  window.va = window.va || function() {
    (window.vaq = window.vaq || []).push(arguments);
  };
})();
