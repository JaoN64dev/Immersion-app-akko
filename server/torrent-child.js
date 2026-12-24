const express = require('express');
const { router } = require('./torrent');

process.on('disconnect', () => process.exit());
express().use(router).listen(process.argv[2], () => process.send('ready'));
