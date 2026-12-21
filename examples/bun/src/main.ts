import contract from '../config/app.ts';

const config = contract.loadSync();

const listen: { port: number; idleTimeout: number } = {
	port: config.server.port,
	idleTimeout: config.server.idle_timeout,
};

console.log(JSON.stringify({ config, listen }));
