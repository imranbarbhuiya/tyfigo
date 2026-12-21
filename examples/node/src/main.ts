import contract from '../config/app.ts';

const config = await contract.load();

console.log(JSON.stringify(config));
