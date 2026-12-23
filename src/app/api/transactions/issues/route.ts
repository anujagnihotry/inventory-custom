import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(request: NextRequest) {
  try {
    const issues = await prisma.issue.findMany({
      include: {
        buyer: { select: { id: true, name: true } },
        consignee: { select: { id: true, name: true } },
      },
      orderBy: { date: "desc" },
    });

    return NextResponse.json(issues);
  } catch (error) {
    console.error("Error fetching issues:", error);
    return NextResponse.json(
      { error: "Failed to fetch issues" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      date,
      consigneeId,
      buyerId,
      total,
      roundOff,
      vehicleNo,
      transport,
      freight,
      remark,
      jobNo,
      details,
    } = body;

    if (!date || !consigneeId || !buyerId || !details?.length) {
      return NextResponse.json(
        { error: "Date, consignee, buyer, and at least one detail line are required" },
        { status: 400 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // Create the issue with details
      const issue = await tx.issue.create({
        data: {
          date: new Date(date),
          consigneeId: parseInt(consigneeId),
          buyerId: parseInt(buyerId),
          total: parseFloat(total) || 0,
          roundOff: parseFloat(roundOff) || 0,
          vehicleNo: vehicleNo || null,
          transport: transport || null,
          freight: parseFloat(freight) || 0,
          remark: remark || null,
          jobNo: jobNo || null,
          details: {
            create: details.map(
              (d: {
                productId: number;
                quantity: number;
                price: number;
                freight: number;
                total: number;
                issuePrice: number;
                remark: string;
                hsn?: string;
                gst?: number;
              }) => ({
                productId: parseInt(String(d.productId)),
                quantity: parseFloat(String(d.quantity)),
                price: parseFloat(String(d.price)),
                freight: parseFloat(String(d.freight)) || 0,
                total: parseFloat(String(d.total)),
                issuePrice: parseFloat(String(d.issuePrice)) || 0,
                remark: d.remark || null,
                hsn: d.hsn || null,
                gst: d.gst || 0,
              })
            ),
          },
        },
        include: { details: true },
      });

      // Deduct from stock using FIFO
      for (const detail of issue.details) {
        let remaining = Number(detail.quantity);

        const stocks = await tx.stock.findMany({
          where: {
            productId: detail.productId,
            quantity: { gt: 0 },
          },
          orderBy: { addedDate: "asc" },
        });

        for (const stock of stocks) {
          if (remaining <= 0) break;

          const deductQty = Math.min(remaining, Number(stock.quantity));

          await tx.stock.update({
            where: { id: stock.id },
            data: { quantity: { decrement: deductQty } },
          });

          await tx.issueStockRecord.create({
            data: {
              issueId: issue.id,
              stockId: stock.id,
              quantity: deductQty,
            },
          });

          remaining -= deductQty;
        }

        // If stock was insufficient, create a negative stock record for the remainder
        if (remaining > 0) {
          const negativeStock = await tx.stock.create({
            data: {
              productId: detail.productId,
              quantity: -remaining,
              price: 0,
              addedDate: new Date(date),
              transactionId: 0,
            },
          });
          await tx.issueStockRecord.create({
            data: {
              issueId: issue.id,
              stockId: negativeStock.id,
              quantity: remaining,
            },
          });
        }
      }

      return issue;
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    console.error("Error creating issue:", error);
    return NextResponse.json(
      { error: "Failed to create issue" },
      { status: 500 }
    );
  }
}
