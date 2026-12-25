const unavailable = (): never => {
  throw new Error("扩展里没有本机文件");
};

const unavailableAsync = async (): Promise<never> => unavailable();

export const readFileSync = unavailable;
export const appendFile = unavailableAsync;

export const chmod = unavailableAsync;

export const mkdir = unavailableAsync;

export const readdir = unavailableAsync;

export const unlink = unavailableAsync;

export const writeFile = unavailableAsync;
