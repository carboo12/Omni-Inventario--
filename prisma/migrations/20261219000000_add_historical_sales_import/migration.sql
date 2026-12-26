-- AlterTable: ImportHistory.kind
ALTER TABLE `importhistory` ADD COLUMN `kind` VARCHAR(191) NOT NULL DEFAULT 'INVENTORY';

-- AlterTable: CashRegisterSession.isHistoricalImport
ALTER TABLE `cashregistersession` ADD COLUMN `isHistoricalImport` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: SalesInvoice historical import fields
ALTER TABLE `salesinvoice`
  ADD COLUMN `isHistoricalImport` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `importBatchId` VARCHAR(191) NULL,
  ADD COLUMN `externalInvoiceNumber` VARCHAR(191) NULL,
  ADD COLUMN `historicalRowHash` VARCHAR(191) NULL;

CREATE UNIQUE INDEX `SalesInvoice_historicalRowHash_key` ON `salesinvoice`(`historicalRowHash`);
CREATE INDEX `SalesInvoice_isHistoricalImport_idx` ON `salesinvoice`(`isHistoricalImport`);
CREATE INDEX `SalesInvoice_importBatchId_idx` ON `salesinvoice`(`importBatchId`);

-- AlterTable: SalesInvoiceItem.unitCost
ALTER TABLE `salesinvoiceitem` ADD COLUMN `unitCost` DOUBLE NULL;

-- AlterTable: InventoryMovement historical import fields
ALTER TABLE `inventorymovement`
  ADD COLUMN `productId` VARCHAR(191) NULL,
  ADD COLUMN `isHistoricalImport` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `affectsStock` BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN `importBatchId` VARCHAR(191) NULL;

CREATE INDEX `InventoryMovement_productId_idx` ON `inventorymovement`(`productId`);
CREATE INDEX `InventoryMovement_isHistoricalImport_idx` ON `inventorymovement`(`isHistoricalImport`);
CREATE INDEX `InventoryMovement_importBatchId_idx` ON `inventorymovement`(`importBatchId`);
