function installMediaPermissions(session, getWindow, desktopCapturer, pageUrl) {
  const trusted = contents => !!contents && contents === getWindow()?.webContents && contents.getURL() === pageUrl;
  const allowed = permission => ['media', 'display-capture'].includes(permission);
  session.setPermissionRequestHandler((contents, permission, callback) => callback(trusted(contents) && allowed(permission)));
  session.setPermissionCheckHandler((contents, permission) => trusted(contents) && allowed(permission));
  session.setDisplayMediaRequestHandler(async (request, callback) => {
    const win = getWindow();
    if (!win || request.frame !== win.webContents.mainFrame || !trusted(win.webContents)) return callback({});
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      callback(sources.length ? { video: sources[0], audio: 'loopback' } : {});
    } catch { callback({}); }
  });
}
module.exports = { installMediaPermissions };
