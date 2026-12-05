import { beforeEach } from 'vitest';
import { unblockWrites } from '../src/shell/lock';

// 写入暂停是模块级状态;每个测试开始前复位,免得上一个测试的故障注入影响下一个
beforeEach(() => unblockWrites());
