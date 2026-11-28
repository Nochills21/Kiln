'use strict';

/**
 * Intentionally empty.
 *
 * Kiln's desktop window needs nothing from Node: the page talks to its own
 * Worker and keeps its data in the browser profile. Keeping this file (and
 * contextIsolation) means a page cannot reach the filesystem even if the origin
 * were compromised.
 */
