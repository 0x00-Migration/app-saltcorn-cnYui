// Keep Saltcorn's HTTP and Socket.IO traffic on the application's private socket.
const { Server } = require("node:net");
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  const target = args[0];
  const port = typeof target === "object" && target ? target.port : target;
  if (Number(port) === Number(process.env.APP_PORT)) {
    const callback = args.find((arg) => typeof arg === "function");
    return listen.call(
      this,
      process.env.APP_SOCKET,
      ...(callback ? [callback] : []),
    );
  }
  return listen.apply(this, args);
};
